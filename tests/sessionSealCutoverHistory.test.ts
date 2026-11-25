import { appendFileSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { getPrivateKeyPem, signHexDigest } from "../src/crypto/keys.js";
import { verifyLedgerIntegrity } from "../src/ledger/ledgerVerification.js";
import { jsonlSessionsPath } from "../src/persistence/jsonl/jsonlEventLog.js";
import { openSessionEventStore } from "../src/persistence/openSessionEventStore.js";
import { loadListableSessionHistory, loadScopedSessionEventHistory, loadSessionEventHistory,
  loadSessionEventHistoryWithTrust } from "../src/session/sessionEventHistory.js";
import { SessionService } from "../src/session/sessionService.js";
import { searchSessionSubjects } from "../src/session/sessionSubjectSearch.js";
import { embedEnvelope, SESSION_GENESIS } from "../src/session/sessionTypes.js";
import { workspaceSelfTrust } from "../src/trust/trustContext.js";
import { sha256Hex } from "../src/utils/hash.js";
import { AGENT_ENV_MARKERS } from "../src/vault/operatorContext.js";
import { lockVault } from "../src/vault/vault.js";
import { initWorkspace } from "../src/workspace.js";

let scratch: string;
let workspace: string;
const legacySessionId = "older-native-fixture";
const emptySessionId = "old-empty-fixture";
const marker = "subject-written-in-an-old-format-fixture";
const identity = { agentId: "default", harnessVersion: "seal-history-fixture",
  compositionDigest: sha256Hex("fixture"), policyDigest: sha256Hex("policy") };

beforeEach(() => {
  scratch = realpathSync(mkdtempSync(join(tmpdir(), "amc-cutover-history-")));
  workspace = join(scratch, "workspace");
  for (const name of [...AGENT_ENV_MARKERS, "AMC_NO_SIGN", "AMC_EXPECTED_MONITOR_FINGERPRINT"]) vi.stubEnv(name, undefined);
  vi.stubEnv("AMC_HOME", join(scratch, "home"));
  vi.stubEnv("AMC_SESSION_STORE", "jsonl");
  vi.stubEnv("AMC_VAULT_PASSPHRASE", "disposable-seal-history-fixture");
  vi.stubGlobal("process", Object.create(process, { stdin: { value: { isTTY: true } } }));
  initWorkspace({ workspacePath: workspace, agentId: "default", trustBoundaryMode: "isolated", witnessing: false });
});

afterEach(() => {
  lockVault(workspace);
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  rmSync(scratch, { recursive: true, force: true });
});

/** An independent synthetic old writer signs each fixture record as it is created. */
function writeLegacyHistory(includeEmpty = false, authenticEmpty = true) {
  const store = openSessionEventStore(workspace, "jsonl");
  const key = getPrivateKeyPem(workspace, "ledger-row");
  const seals: string[] = [];
  try {
    for (const id of includeEmpty ? [legacySessionId, emptySessionId] : [legacySessionId]) {
      store.startSession({ sessionId: id, runtime: "unknown", binaryPath: "fixture", binarySha256: sha256Hex("fixture") });
      const empty = id === emptySessionId;
      const tail = empty ? sha256Hex("EMPTY_SESSION") : store.appendSessionEvent({
        sessionId: id, runtime: "unknown", eventType: "audit", meta: { note: marker }
      }).eventHash;
      const signature = signHexDigest(empty && !authenticEmpty ? sha256Hex("a different fixture digest") : tail, key);
      seals.push(JSON.stringify({ op: "seal", session_id: id, ended_ts: Date.now(),
        session_final_event_hash: tail, session_seal_sig: signature }));
    }
  } finally { store.close(); }
  appendFileSync(jsonlSessionsPath(workspace), seals.join("\n") + "\n");
}

function openAndCloseNewSession(id: string) {
  const store = openSessionEventStore(workspace, "jsonl");
  const service = new SessionService(workspace, store);
  try {
    service.open({ ...identity, sessionId: id });
    service.close({ reason: "completed" });
  } finally { service.disposeWithoutClosing(); }
}

test("reads an intact JSONL session beside a genuine legacy-empty session and names the empty finding on selection", () => {
  writeLegacyHistory(true);
  const history = loadSessionEventHistory({ workspace, sessionId: legacySessionId });
  expect(history.events.map(row => row.session_id)).toEqual([legacySessionId]);
  const trusted = loadSessionEventHistoryWithTrust({ workspace, sessionId: legacySessionId }, workspaceSelfTrust(workspace));
  expect(trusted.history.events).toEqual(history.events);
  expect(() => loadSessionEventHistory({ workspace, sessionId: emptySessionId })).toThrow(/legacy empty seal: emptiness is not bound to this session/i);
});

test("opens a generic new JSONL session alongside a genuine legacy-empty session", () => {
  writeLegacyHistory(true);
  openAndCloseNewSession("generic-new");
  expect(loadSessionEventHistory({ workspace, sessionId: "generic-new" }).events.map(row => row.event_type))
    .toEqual(["session/open", "session/close"]);
  const writer = openSessionEventStore(workspace, "jsonl");
  try {
    expect(() => writer.appendSessionEvent({ sessionId: emptySessionId, runtime: "unknown", eventType: "audit", meta: {} }))
      .toThrow("cannot write a session whose evidence failed verification");
    expect(writer.readSessionEvents(emptySessionId)).toEqual([]);
  } finally { writer.close(); }
});

test("never makes an invalid legacy empty seal available to the generic writer or the intact selected reader", () => {
  writeLegacyHistory(true, false);
  expect(() => openAndCloseNewSession("must-not-start")).toThrow();
  expect(() => loadSessionEventHistory({ workspace, sessionId: legacySessionId })).toThrow(/TAMPERED/);
});

test("refuses a generic new session when signed opening and stored identity disagree", () => {
  const record = { sessionId: "raw-session", runtime: "amc", binaryPath: "raw-producer", binarySha256: sha256Hex("fixture") } as const;
  const first = openSessionEventStore(workspace, "jsonl");
  try {
    first.startSession(record);
    first.appendSessionEvent({ sessionId: record.sessionId, runtime: record.runtime, eventType: "session/open",
      meta: embedEnvelope({ agentId: "a-different-identity" }, { v: 1, sessionId: record.sessionId, seq: 0,
        prevSessionEventHash: SESSION_GENESIS, turn: null, step: null, surface: { op: "none" }, synthetic: false }) });
  } finally { first.close(); }

  const reopened = openSessionEventStore(workspace, "jsonl");
  try {
    expect(() => reopened.startSession({ ...record, sessionId: "must-not-start" })).toThrow(/IDENTITY_MISMATCH/);
    expect(() => reopened.appendSessionEvent({ sessionId: "must-not-start", runtime: "amc", eventType: "audit", meta: {} }))
      .toThrow(/IDENTITY_MISMATCH/);
    expect(reopened.readSessionRecord("must-not-start")).toBeNull();
    expect(reopened.readSessionEvents("must-not-start")).toEqual([]);
  } finally { reopened.close(); }
});

test("reopens an authenticated unowned record to complete its missing seal", () => {
  const sessionId = "raw-unowned-session";
  const first = openSessionEventStore(workspace, "jsonl");
  let finalHash: string;
  try {
    first.startSession({ sessionId, runtime: "amc", binaryPath: "raw-producer", binarySha256: sha256Hex("fixture") });
    const identityFields = { v: 1, sessionId, turn: null, step: null, surface: { op: "none" }, synthetic: false } as const;
    const opened = first.appendSessionEvent({ sessionId, runtime: "amc", eventType: "session/open",
      meta: embedEnvelope({ agentId: "raw-producer" }, { ...identityFields, seq: 0, prevSessionEventHash: SESSION_GENESIS }) });
    finalHash = first.appendSessionEvent({ sessionId, runtime: "amc", eventType: "session/close",
      meta: embedEnvelope({}, { ...identityFields, seq: 1, prevSessionEventHash: opened.eventHash }) }).eventHash;
  } finally { first.close(); }

  const reopened = openSessionEventStore(workspace, "jsonl");
  try { expect(reopened.sealSession(sessionId).finalEventHash).toBe(finalHash); } finally { reopened.close(); }
  expect(loadSessionEventHistory({ workspace, sessionId, requireSealed: true }).sealed).toBe(true);
});

test("rejects an old-format record made after the known mark in JSONL readers and the generic writer", () => {
  openAndCloseNewSession("first-modern");
  writeLegacyHistory();
  const selected = { workspace, sessionId: legacySessionId };
  expect.soft(() => loadSessionEventHistory(selected)).toThrow(/TAMPERED/);
  expect.soft(() => loadSessionEventHistoryWithTrust(selected, workspaceSelfTrust(workspace))).toThrow(/TAMPERED/);
  expect.soft(() => loadListableSessionHistory(workspace)).toThrow(/TAMPERED/);
  expect.soft(() => loadScopedSessionEventHistory(selected, "export")).toThrow(/TAMPERED/);
  expect.soft(searchSessionSubjects(workspace, [marker])).toMatchObject({ complete: false, hits: [], coverageFailures: ["history-unverified"] });
  expect.soft(() => openAndCloseNewSession("blocked-by-mark")).toThrow(/failed (?:authentication|verification)/);
});

test("permits the same authenticated historic-format history when this home has no mark", () => {
  openAndCloseNewSession("first-modern");
  writeLegacyHistory();
  vi.stubEnv("AMC_HOME", join(scratch, "fresh-home"));
  expect(loadSessionEventHistory({ workspace, sessionId: legacySessionId }).events.map(row => row.session_id)).toEqual([legacySessionId]);
  expect(searchSessionSubjects(workspace, [marker])).toMatchObject({ complete: true, hits: [{ sessionId: legacySessionId }] });
  const verdict = verifyLedgerIntegrity(workspace);
  expect(verdict).toMatchObject({ ok: true, sealDowngradeChecked: false, legacySeals: 1 });
  openAndCloseNewSession("allowed-without-mark");
});
