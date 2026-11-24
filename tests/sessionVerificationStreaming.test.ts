import { generateKeyPairSync } from "node:crypto";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, test, vi } from "vitest";
import { getPrivateKeyPem, getPublicKeyPem, signHexDigest } from "../src/crypto/keys.js";
import { signingKeyId } from "../src/keys/algorithmPolicy.js";
import { canonicalMetadataForHash } from "../src/ledger/eventHash.js";
import { openSessionEventStore } from "../src/persistence/openSessionEventStore.js";
import type { StoredSessionVerifyOptions } from "../src/persistence/sessionStoreVerification.js";
import { SessionService } from "../src/session/sessionService.js";
import { SESSION_ENVELOPE_META_KEY } from "../src/session/sessionTypes.js";
import type { EvidenceEvent, SessionRecord } from "../src/types.js";
import { sha256Hex } from "../src/utils/hash.js";
import { lockVault } from "../src/vault/vault.js";
import { initWorkspace } from "../src/workspace.js";
import { expectStoredMetadataParity } from "./helpers/sessionVerificationParity.js";
import { pinnedTrust } from "./helpers/trustContext.js";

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
  let publicKey: string;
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
    publicKey = getPublicKeyPem(workspace, "monitor");
    pin = sha256Hex(publicKey);
    edge = rows.findIndex(row => row.session_id === spanningSession);
    if (edge < 1 || rows.length - edge < 5) throw new Error("The fixture must span three verification windows.");
  });

  afterAll(() => {
    lockVault(workspace);
    vi.unstubAllEnvs();
    rmSync(root, { recursive: true, force: true });
  });

  function expectFindings(errors: readonly string[], events = rows, options: StoredSessionVerifyOptions = {}, anchored = true) {
    const { expectedMonitorFingerprint = pin, sessionRecords = records } = options;
    const windows = [events.slice(0, edge), events.slice(edge, edge + 2), events.slice(edge + 2)];
    expectStoredMetadataParity(workspace, windows, { ...options, sessionRecords, expectedMonitorFingerprint }, {
      ok: errors.length === 0, errors, trustRoot: { anchored, monitorFingerprint: pin, expectedFingerprint: expectedMonitorFingerprint }
    });
  }

  function withSealedTail(tail: EvidenceEvent): SessionRecord[] {
    return records.map(record => record.session_id === tail.session_id ? { ...record, session_final_event_hash: tail.event_hash,
      session_seal_sig: signHexDigest(tail.event_hash, key) } : record);
  }

  test("intact chain keeps a complete earlier session and a session spanning windows", () => {
    expectFindings([]);
  });

  test("intrinsic integrity without an independent pin stays unanchored", () => {
    expectFindings([], rows, { expectedMonitorFingerprint: null }, false);
  });

  test("a matching pin does not override explicit issuer distrust", () => {
    const issuerId = signingKeyId(publicKey);
    if (issuerId === null) throw new Error("Missing fixture issuer identity.");
    const trust = pinnedTrust([{ publicKeyPem: publicKey, purposes: ["ledger-row"] }], { distrust: [{
      keyId: issuerId, distrustedFrom: null, reason: "key-compromise", note: "Fixture distrust", source: "fixture operator"
    }] });
    expectFindings(["trust root: ledger issuer distrusted"], rows, { trust }, false);
  });

  test("reports hash and signature corruption at the first row of the next window", () => {
    const otherSigner = generateKeyPairSync("ed25519").privateKey.export({ format: "pem", type: "pkcs8" }).toString();
    const target = rows[edge]!;
    const changed = { ...editMeta(target, { injected: true }), writer_sig: signHexDigest(target.event_hash, otherSigner) };
    const events = rows.map((row, index) => index === edge ? changed : row);
    expectFindings([
      `Event ${target.id} event_hash mismatch`, `Event ${target.id} writer signature invalid`
    ], events);
  });

  test("detects a re-signed duplicate id across distant windows without another integrity failure", () => {
    const duplicateId = rows[0]!.id;
    const tail = reseal({ ...rows.at(-1)!, id: duplicateId }, key);
    expectFindings([`Event ${duplicateId} duplicate event id`], [...rows.slice(0, -1), tail], { sessionRecords: withSealedTail(tail) });
  });

  test.each([
    { name: "malformed metadata", change: (row: EvidenceEvent) => ({ ...row, meta_json: "{" }), finding: "A persisted event has malformed metadata." },
    { name: "unsupported envelope version", change: (row: EvidenceEvent) => editEnvelope(row, { v: 2 }),
      finding: "Unsupported session envelope version; signed rows are never migrated in place." },
    { name: "malformed envelope shape", change: (row: EvidenceEvent) => editEnvelope(row, { seq: "invalid" }), finding: "Malformed native session envelope." },
    { name: "missing native envelope", change: (row: EvidenceEvent) => ({ ...row, meta_json: "{}" }),
      finding: "Native event has no supported session envelope; history cannot silently skip it." }
  ])("reports re-signed $name without hash, signature or seal findings", ({ change, finding }) => {
    const tail = reseal(change(rows.at(-1)!), key);
    expectFindings([`Event ${tail.id} ${finding}`], [...rows.slice(0, -1), tail], { sessionRecords: withSealedTail(tail) });
  });

  test("accepts a signed legacy audit row without a native envelope", () => {
    const tail = reseal({ ...rows.at(-1)!, event_type: "audit", meta_json: "{}" }, key);
    expectFindings([], [...rows.slice(0, -1), tail], { sessionRecords: withSealedTail(tail) });
  });

  test("checks an earlier session's tail after all event windows and refuses forged lifecycle data", () => {
    const earlierTail = [...rows].reverse().find(row => row.session_id === earlierSession);
    if (!earlierTail) throw new Error("Missing earlier session tail.");
    const otherHash = sha256Hex("not this session tail");
    const lifecycle = records.map(record => record.session_id === earlierSession ? { ...record, session_final_event_hash: otherHash,
      session_seal_sig: signHexDigest(otherHash, key) } : record);
    expectFindings([
      `Session ${earlierSession} seal names ${otherHash.slice(0, 16)}… but its last event is ${earlierTail.event_hash.slice(0, 16)}…`
    ], rows, { sessionRecords: lifecycle });
  });

  test("reports both absent event rows and the invalid seal on a lifecycle record", () => {
    const recordOnly: SessionRecord = { ...records[0]!, session_id: "record-only", session_seal_sig: Buffer.alloc(64, 7).toString("base64") };
    expectFindings([
      "Session record-only seal names an event hash but it has no stored events",
      "Session record-only seal signature invalid"
    ], rows, { sessionRecords: [...records, recordOnly] });
  });

  test("preserves finding order across trust, global chain, native envelope, missing lifecycle and seals", () => {
    const target = rows[edge]!;
    const changed = { ...editEnvelope(target, { sessionId: "different-session", seq: 5, prevSessionEventHash: sha256Hex("wrong session link") }),
      prev_event_hash: sha256Hex("wrong global link"), writer_sig: Buffer.alloc(64, 7).toString("base64") };
    const events = rows.map((row, index) => index === edge ? changed : row);
    const lifecycle = records.filter(record => record.session_id !== spanningSession)
      .map(record => record.session_id === earlierSession ? { ...record, session_seal_sig: null } : record);
    const wrongPin = sha256Hex("not the operator pin");
    expectFindings([
      `trust root: monitor key fingerprint ${pin.slice(0, 16)}… does not match the expected ${wrongPin.slice(0, 16)}… — the evidence may have been re-signed with a substituted key`,
      `Event ${target.id} previous hash mismatch`, `Event ${target.id} event_hash mismatch`, `Event ${target.id} writer signature invalid`,
      `Event ${target.id} session envelope sessionId mismatch`, `Event ${target.id} session sequence mismatch (expected 0, found 5)`,
      `Event ${target.id} session chain mismatch`,
      ...rows.filter(row => row.session_id === spanningSession).map(row => `Event ${row.id} references missing session ${spanningSession}`),
      `Session ${earlierSession} seal signature invalid`
    ], events, { sessionRecords: lifecycle, expectedMonitorFingerprint: wrongPin }, false);
  });
});
