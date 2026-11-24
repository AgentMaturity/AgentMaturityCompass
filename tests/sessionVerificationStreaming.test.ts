import { generateKeyPairSync } from "node:crypto";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { getPrivateKeyPem, getPublicKeyPem, signHexDigest } from "../src/crypto/keys.js";
import { canonicalMetadataForHash } from "../src/ledger/eventHash.js";
import { openSessionEventStore } from "../src/persistence/openSessionEventStore.js";
import { SessionService } from "../src/session/sessionService.js";
import { SESSION_ENVELOPE_META_KEY } from "../src/session/sessionTypes.js";
import type { EvidenceEvent, SessionRecord } from "../src/types.js";
import { sha256Hex } from "../src/utils/hash.js";
import { lockVault } from "../src/vault/vault.js";
import { initWorkspace } from "../src/workspace.js";
import { expectStoredMetadataParity } from "./helpers/sessionVerificationParity.js";

const earlierSession = "earlier-session";
const spanningSession = "spanning-session";
const backends = ["sqlite", "jsonl"] as const;
type Backend = typeof backends[number];

function recordSession(workspace: string, backend: Backend, sessionId: string): void {
  const service = new SessionService(workspace, openSessionEventStore(workspace, backend));
  try {
    service.open({ sessionId, agentId: "default", harnessVersion: "fixture",
      compositionDigest: sha256Hex("composition"), policyDigest: sha256Hex("policy") });
    service.startTurn({ trigger: "user" });
    service.recordUserMessage("synthetic transcript content");
    service.endTurn({ reason: "cancelled", cause: { kind: "hook", reason: "fixture guard" } });
    service.sealTurn();
    service.close({ reason: "cancelled" });
  } finally { service.disposeWithoutClosing(); }
}

function readFixture(workspace: string, backend: Backend) {
  const store = openSessionEventStore(workspace, backend, { readOnly: true });
  try {
    const rows = [...store.readAllEvents()];
    const ids = [...new Set(rows.map(row => row.session_id))];
    const records = ids.map(id => {
      const record = store.readSessionRecord(id);
      if (!record) throw new Error("Missing lifecycle fixture.");
      return record;
    });
    return { rows, records };
  } finally { store.close(); }
}

function reseal(row: EvidenceEvent, key: string): EvidenceEvent {
  const metadata = canonicalMetadataForHash({ id: row.id, ts: row.ts, sessionId: row.session_id, runtime: row.runtime,
    eventType: row.event_type, payloadPath: row.canonical_payload_path ?? row.payload_path,
    payloadInline: row.canonical_payload_inline ?? row.payload_inline, metaJson: row.meta_json });
  const event_hash = sha256Hex(`${row.prev_event_hash}${metadata}${row.payload_sha256}`);
  return { ...row, event_hash, writer_sig: signHexDigest(event_hash, key) };
}

function editMeta(row: EvidenceEvent, patch: Record<string, unknown>): EvidenceEvent {
  return { ...row, meta_json: JSON.stringify({ ...JSON.parse(row.meta_json) as Record<string, unknown>, ...patch }) };
}

function editEnvelope(row: EvidenceEvent, patch: Record<string, unknown>): EvidenceEvent {
  const meta = JSON.parse(row.meta_json) as Record<string, Record<string, unknown>>;
  return editMeta(row, { [SESSION_ENVELOPE_META_KEY]: { ...meta[SESSION_ENVELOPE_META_KEY], ...patch } });
}

describe.each(backends)("%s streamed session metadata verification", backend => {
  let root: string;
  let workspace: string;
  let rows: EvidenceEvent[];
  let records: SessionRecord[];
  let key: string;
  let pin: string;
  let edge: number;

  beforeAll(() => {
    root = realpathSync(mkdtempSync(join(tmpdir(), "amc-session-stream-parity-")));
    workspace = join(root, "workspace");
    vi.stubEnv("AMC_HOME", join(root, "home"));
    vi.stubEnv("AMC_SESSION_STORE", undefined);
    vi.stubEnv("AMC_EXPECTED_MONITOR_FINGERPRINT", undefined);
    vi.stubEnv("AMC_NO_SIGN", undefined);
    initWorkspace({ workspacePath: workspace, agentId: "default", trustBoundaryMode: "isolated" });
    recordSession(workspace, backend, earlierSession);
    recordSession(workspace, backend, spanningSession);
    ({ rows, records } = readFixture(workspace, backend));
    key = getPrivateKeyPem(workspace, "ledger-row");
    pin = sha256Hex(getPublicKeyPem(workspace, "monitor"));
    edge = rows.findIndex(row => row.session_id === spanningSession);
    if (edge < 1 || rows.length - edge < 5) throw new Error("The fixture must span three verification windows.");
  });

  afterAll(() => {
    lockVault(workspace);
    vi.unstubAllEnvs();
    rmSync(root, { recursive: true, force: true });
  });

  function verify(events = rows, lifecycle = records, expectedPin = pin) {
    return expectStoredMetadataParity(workspace, [events.slice(0, edge), events.slice(edge, edge + 2), events.slice(edge + 2)],
      { sessionRecords: lifecycle, expectedMonitorFingerprint: expectedPin });
  }

  test("intact chain keeps a complete earlier session and a session spanning windows", () => {
    expect(verify()).toEqual({ ok: true, errors: [], trustRoot: { anchored: true, monitorFingerprint: pin, expectedFingerprint: pin } });
  });

  test("reports hash and signature corruption at the first row of the next window", () => {
    const otherSigner = generateKeyPairSync("ed25519").privateKey.export({ format: "pem", type: "pkcs8" }).toString();
    const target = rows[edge]!;
    const changed = { ...editMeta(target, { injected: true }), writer_sig: signHexDigest(target.event_hash, otherSigner) };
    const events = rows.map((row, index) => index === edge ? changed : row);
    expect(verify(events)).toMatchObject({ ok: false, errors: [
      `Event ${target.id} event_hash mismatch`, `Event ${target.id} writer signature invalid`
    ] });
  });

  test("detects a re-signed duplicate id across distant windows without another integrity failure", () => {
    const duplicateId = rows[0]!.id;
    const tail = reseal({ ...rows.at(-1)!, id: duplicateId }, key);
    const lifecycle = records.map(record => record.session_id === tail.session_id ? { ...record, session_final_event_hash: tail.event_hash,
      session_seal_sig: signHexDigest(tail.event_hash, key) } : record);
    expect(verify([...rows.slice(0, -1), tail], lifecycle)).toMatchObject({ ok: false, errors: [
      `Event ${duplicateId} duplicate event id`
    ] });
  });

  test("checks an earlier session's tail after all event windows and refuses forged lifecycle data", () => {
    const earlierTail = [...rows].reverse().find(row => row.session_id === earlierSession);
    if (!earlierTail) throw new Error("Missing earlier session tail.");
    const otherHash = sha256Hex("not this session tail");
    const lifecycle = records.map(record => record.session_id === earlierSession ? { ...record, session_final_event_hash: otherHash,
      session_seal_sig: signHexDigest(otherHash, key) } : record);
    expect(verify(rows, lifecycle)).toMatchObject({ ok: false, errors: [
      `Session ${earlierSession} seal names ${otherHash.slice(0, 16)}… but its last event is ${earlierTail.event_hash.slice(0, 16)}…`
    ] });
  });

  test("preserves finding order across trust, global chain, native envelope, missing lifecycle and seals", () => {
    const target = rows[edge]!;
    const changed = { ...editEnvelope(target, { sessionId: "different-session", seq: 5, prevSessionEventHash: sha256Hex("wrong session link") }),
      prev_event_hash: sha256Hex("wrong global link"), writer_sig: Buffer.alloc(64, 7).toString("base64") };
    const events = rows.map((row, index) => index === edge ? changed : row);
    const lifecycle = records.filter(record => record.session_id !== spanningSession)
      .map(record => record.session_id === earlierSession ? { ...record, session_seal_sig: null } : record);
    const wrongPin = sha256Hex("not the operator pin");
    expect(verify(events, lifecycle, wrongPin)).toMatchObject({ ok: false, errors: [
      `trust root: monitor key fingerprint ${pin.slice(0, 16)}… does not match the expected ${wrongPin.slice(0, 16)}… — the evidence may have been re-signed with a substituted key`,
      `Event ${target.id} previous hash mismatch`, `Event ${target.id} event_hash mismatch`, `Event ${target.id} writer signature invalid`,
      `Event ${target.id} session envelope sessionId mismatch`, `Event ${target.id} session sequence mismatch (expected 0, found 5)`,
      `Event ${target.id} session chain mismatch`,
      ...rows.filter(row => row.session_id === spanningSession).map(row => `Event ${row.id} references missing session ${spanningSession}`),
      `Session ${earlierSession} seal signature invalid`
    ], trustRoot: { anchored: false, monitorFingerprint: pin, expectedFingerprint: wrongPin } });
  });
});
