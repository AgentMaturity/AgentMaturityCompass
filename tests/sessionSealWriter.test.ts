import Database from "better-sqlite3";
import { mkdirSync, mkdtempSync, renameSync, rmSync } from "node:fs";
import { warningType } from "./helpers/warningType.js";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as startMark from "../src/session/sessionStartMark.js";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { getPublicKeyPem, verifyHexDigest } from "../src/crypto/keys.js";
import * as highWater from "../src/keys/highWater.js";
import { openLedger, verifyEvidenceEventIntegrity } from "../src/ledger/ledger.js";
import * as ledgerVerification from "../src/ledger/ledgerVerification.js";
import { openSessionEventStore } from "../src/persistence/openSessionEventStore.js";
import { readSessionSealBoundary } from "../src/session/sessionSealBoundary.js";
import { SessionService } from "../src/session/sessionService.js";
import { decodeSessionSeal, sessionSealDigest } from "../src/trust/sessionSealFormat.js";
import type { EvidenceEvent } from "../src/types.js";
import { sha256Hex } from "../src/utils/hash.js";
import { lockVault } from "../src/vault/vault.js";
import { initWorkspace } from "../src/workspace.js";

let root: string;
let workspace: string;
const fixtureDigest = sha256Hex("fixture binary");

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "amc-seal-writer-"));
  workspace = join(root, "workspace");
  mkdirSync(workspace);
  vi.stubEnv("AMC_HOME", join(root, "amc-home"));
  vi.stubEnv("AMC_SESSION_STORE", undefined);
  vi.stubEnv("AMC_NO_SIGN", undefined);
  vi.stubEnv("AMC_VAULT_PASSPHRASE", "session seal writer test fixture");
  initWorkspace({ workspacePath: workspace, agentId: "default", trustBoundaryMode: "isolated", witnessing: false });
});

afterEach(() => {
  lockVault(workspace);
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});

function boundary(backend: "sqlite" | "jsonl", rows: readonly EvidenceEvent[]) {
  return readSessionSealBoundary(workspace, backend, { eventCount: rows.length, eventHashAt: position => rows[position - 1]?.event_hash });
}

function start(sessionId: string) {
  return { sessionId, runtime: "unknown" as const, binaryPath: "seal-fixture", binarySha256: fixtureDigest };
}

function audit(sessionId: string) { return { sessionId, runtime: "unknown" as const, eventType: "audit" as const, meta: {} }; }

it("finishing a committed checkpoint never warns if the workspace moves before the queued callback", async () => {
  const warnings = vi.spyOn(process, "emitWarning").mockImplementation(() => {});
  const ledger = openLedger(workspace);
  try {
    ledger.startSession(start("moved"));
    ledger.appendEvidence(audit("moved"));
    ledger.sealSession("moved");
    expect(boundary("sqlite", ledger.getAllEvents()).status).toBe("checked");
  } finally { ledger.close(); }
  const next = join(root, "moved");
  renameSync(workspace, next);
  try {
    await Promise.resolve();
    expect(warnings.mock.calls.map(warningType)).not.toContain("AmcSessionSealWarning");
  } finally { renameSync(next, workspace); }
});

it("refuses a new generic SQLite session when the shared prefix verifier detects a seal downgrade", () => {
  const store = openSessionEventStore(workspace, "sqlite");
  const service = new SessionService(workspace, store);
  try {
    store.startSession(start("checkpoint"));
    store.appendSessionEvent(audit("checkpoint"));
    store.sealSession("checkpoint");
    expect(boundary("sqlite", store.readAllEvents()).status).toBe("checked");
    const clean = ledgerVerification.verifyNativeSessionStart(workspace);
    expect(clean.chain.ok).toBe(true);
    const check = vi.spyOn(ledgerVerification, "verifyNativeSessionStart").mockReturnValue({ ...clean,
      chain: { ok: false, errors: ["A fixture session has a legacy seal after the session seal format cutover."] } });
    const sessionId = "generic-sqlite-start";
    expect(() => service.open({ sessionId, agentId: "default", harnessVersion: "fixture",
      compositionDigest: fixtureDigest, policyDigest: fixtureDigest })).toThrow(/session start refused.*history failed authentication/i);
    expect(check).toHaveBeenCalledTimes(1);
    expect(store.readSessionRecord(sessionId)).toBeNull();
    expect(store.readSessionEvents(sessionId)).toEqual([]);
  } finally { service.disposeWithoutClosing(); }
});

function sealedCheckpoint(store: ReturnType<typeof openSessionEventStore>) {
  store.startSession(start("checkpoint"));
  store.appendSessionEvent(audit("checkpoint"));
  store.sealSession("checkpoint");
  expect(boundary("sqlite", store.readAllEvents()).status).toBe("checked");
}

it("refuses a generic SQLite start past the mark that reuses the id of orphaned signed rows", () => {
  const store = openSessionEventStore(workspace, "sqlite");
  const service = new SessionService(workspace, store);
  try {
    sealedCheckpoint(store);
    const sessionId = "reused-orphan-id";
    store.appendSessionEvent(audit(sessionId));
    expect(() => service.open({ sessionId, agentId: "default", harnessVersion: "fixture",
      compositionDigest: fixtureDigest, policyDigest: fixtureDigest })).toThrow(/already belongs to persisted history/);
    expect(store.readSessionRecord(sessionId)).toBeNull();
  } finally { service.disposeWithoutClosing(); }
});

it("authenticates a generic SQLite start past the mark before the write lock and again while holding it", () => {
  const store = openSessionEventStore(workspace, "sqlite");
  const service = new SessionService(workspace, store);
  try {
    sealedCheckpoint(store);
    const verify = startMark.verifySessionStartHistory;
    const competingWriters: unknown[] = [];
    vi.spyOn(startMark, "verifySessionStartHistory").mockImplementation((...args) => {
      const other = new Database(join(workspace, ".amc", "evidence.sqlite"), { timeout: 0 });
      try { other.exec("BEGIN IMMEDIATE"); other.exec("ROLLBACK"); competingWriters.push(null); }
      catch (error) { competingWriters.push(error); }
      finally { other.close(); }
      return verify(...args);
    });
    service.open({ sessionId: "fenced-start", agentId: "default", harnessVersion: "fixture",
      compositionDigest: fixtureDigest, policyDigest: fixtureDigest });
    // The first authentication runs before the lock; the repeat under the IMMEDIATE lock reads only rows added since.
    expect(competingWriters).toHaveLength(2);
    expect(competingWriters[0]).toBeNull();
    expect(String(competingWriters[1])).toMatch(/SQLITE_BUSY|database is locked/i);
    expect(store.readSessionRecord("fenced-start")).not.toBeNull();
  } finally { service.disposeWithoutClosing(); }
});

it("publishes only the durable SQLite prefix after outer commit and leaves a rolled-back candidate unchecked", async () => {
  const ledger = openLedger(workspace);
  const interrupted = new Error("roll back the enclosing fixture transaction");
  try {
    ledger.startSession(start("durable"));
    ledger.appendEvidence(audit("durable"));
    const before = ledger.getAllEvents();
    const recordMark = vi.spyOn(highWater, "recordHighWater");
    const rolledBack = ledger.db.transaction(() => {
      ledger.startSession(start("test-seal"));
      ledger.appendEvidence(audit("test-seal"));
      ledger.sealSession("test-seal");
      expect(boundary("sqlite", before)).toEqual({ status: "unchecked" });
      throw interrupted;
    });
    expect(() => rolledBack.immediate()).toThrow(interrupted);
    expect(boundary("sqlite", before)).toEqual({ status: "unchecked" });
    expect(ledger.getAllEvents()).toEqual(before);
    await Promise.resolve();
    expect(recordMark.mock.calls.filter(([key]) => key.startsWith("session-seal-origin:"))).toEqual([]);
    recordMark.mockRestore();
    ledger.db.transaction(() => {
      ledger.startSession(start("test-seal"));
      ledger.appendEvidence(audit("test-seal"));
      ledger.sealSession("test-seal");
      expect(boundary("sqlite", before)).toEqual({ status: "unchecked" });
    }).immediate();
    const sealed = ledger.getAllSessions().find(row => row.session_id === "test-seal")!;
    const decoded = decodeSessionSeal(sealed.session_seal_sig!);
    expect(decoded?.version).toBe(2);
    expect(verifyHexDigest(sessionSealDigest("test-seal", sealed.session_final_event_hash), decoded!.signature,
      getPublicKeyPem(workspace, "monitor"))).toBe(true);
    expect(boundary("sqlite", ledger.getAllEvents())).toEqual({ status: "unchecked" });
    await Promise.resolve();
    expect(boundary("sqlite", ledger.getAllEvents())).toEqual({ status: "checked", cutoverEventCount: before.length, cutoverPosition: before.length + 1 });
  } finally { ledger.close(); }
});

it("keeps the first committed SQLite origin across two synchronous outer transactions", async () => {
  const ledger = openLedger(workspace);
  const commit = ledger.db.transaction((sessionId: string) => {
    ledger.startSession(start(sessionId));
    ledger.appendEvidence(audit(sessionId));
    ledger.sealSession(sessionId);
  });
  try {
    commit.immediate("first-commit");
    commit.immediate("second-commit");
    expect(ledger.getAllSessions().map(record => decodeSessionSeal(record.session_seal_sig ?? "")?.version)).toEqual([2, 2]);
    await Promise.resolve();
    expect(boundary("sqlite", ledger.getAllEvents())).toEqual({ status: "checked", cutoverEventCount: 0, cutoverPosition: 1 });
  } finally { ledger.close(); }
});

it("verifies a selected SQLite event against its later signed tail and cutover", () => {
  const ledger = openLedger(workspace);
  const sessionId = "selected-event-fixture";
  try {
    ledger.startSession(start(sessionId));
    const first = ledger.appendEvidenceDetailed(audit(sessionId));
    const input = { ledger, eventId: first.id, requireSealedSession: true };
    expect(verifyEvidenceEventIntegrity(input).errors).toEqual([`Session ${sessionId} missing seal`]);
    ledger.appendEvidenceDetailed(audit(sessionId));
    ledger.sealSession(sessionId);
    expect(verifyEvidenceEventIntegrity(input)).toMatchObject({ ok: true, errors: [], sealDowngradeChecked: true });
  } finally { ledger.close(); }
});

it.each(["sqlite", "jsonl"] as const)("marks the current prefix when first sealing rowless history on %s", backend => {
  let store = openSessionEventStore(workspace, backend);
  try {
    store.startSession(start("empty"));
    const sealed = store.sealSession("empty");
    const decoded = decodeSessionSeal(sealed.sealSig);
    expect(decoded?.version).toBe(2);
    expect(verifyHexDigest(sessionSealDigest("empty", null), decoded!.signature, getPublicKeyPem(workspace, "monitor"))).toBe(true);
    expect(boundary(backend, store.readAllEvents())).toEqual({ status: "checked", cutoverEventCount: 0, cutoverPosition: 1 });
    store.close();
    vi.stubEnv("AMC_HOME", join(root, "different-amc-home"));
    store = openSessionEventStore(workspace, backend);
    expect(store.readSessionRecord("empty")?.session_seal_sig).toBe(sealed.sealSig);
    expect(boundary(backend, store.readAllEvents())).toEqual({ status: "unchecked" });
    store.startSession(start("next"));
    expect(decodeSessionSeal(store.sealSession("next").sealSig)?.version).toBe(2);
    expect(boundary(backend, store.readAllEvents())).toEqual({ status: "checked", cutoverEventCount: 0, cutoverPosition: 1 });
  } finally { store.close(); }
});

it.each(["sqlite", "jsonl"] as const)("uses the first event this machine wrote on %s after a restart", backend => {
  let store = openSessionEventStore(workspace, backend);
  try {
    store.startSession(start("old"));
    store.appendSessionEvent(audit("old"));
    store.sealSession("old");
    store.close();
    vi.stubEnv("AMC_HOME", join(root, "different-amc-home"));
    store = openSessionEventStore(workspace, backend);
    expect(boundary(backend, store.readAllEvents())).toEqual({ status: "unchecked" });
    store.startSession(start("next"));
    store.appendSessionEvent(audit("next"));
    store.appendSessionEvent(audit("next"));
    store.close();
    store = openSessionEventStore(workspace, backend);
    expect(boundary(backend, store.readAllEvents())).toEqual({ status: "unchecked" });
    expect(decodeSessionSeal(store.sealSession("next").sealSig)?.version).toBe(2);
    const rows = store.readAllEvents();
    expect(boundary(backend, rows)).toEqual({ status: "checked", cutoverEventCount: 1, cutoverPosition: 2 });
    expect(() => boundary(backend, rows.slice(0, 0))).toThrow("ROLLBACK_DETECTED");
  } finally { store.close(); }
});

it.each(["sqlite", "jsonl"] as const)("anchors the completed tail on %s if the first event was written on a different machine", backend => {
  let store = openSessionEventStore(workspace, backend);
  try {
    store.startSession(start("origin-on-another-machine"));
    store.appendSessionEvent(audit("origin-on-another-machine"));
    store.close();
    vi.stubEnv("AMC_HOME", join(root, "different-amc-home"));
    store = openSessionEventStore(workspace, backend);
    store.appendSessionEvent(audit("origin-on-another-machine"));
    expect(decodeSessionSeal(store.sealSession("origin-on-another-machine").sealSig)?.version).toBe(2);
    const rows = store.readAllEvents();
    expect(boundary(backend, rows)).toEqual({ status: "checked", cutoverEventCount: rows.length, cutoverPosition: rows.length + 1 });
    expect(() => boundary(backend, rows.slice(0, -1))).toThrow("ROLLBACK_DETECTED");
  } finally { store.close(); }
});

it.each(["sqlite", "jsonl"] as const)("recognizes a rowless local start on %s after reopening the writer", backend => {
  let store = openSessionEventStore(workspace, backend);
  try {
    store.startSession(start("older"));
    store.appendSessionEvent(audit("older"));
    store.startSession(start("paused-before-first-event"));
    store.startSession(start("start-in-different-home"));
    store.close();
    store = openSessionEventStore(workspace, backend);
    store.appendSessionEvent(audit("paused-before-first-event"));
    store.sealSession("paused-before-first-event");
    expect(boundary(backend, store.readAllEvents())).toEqual({ status: "checked", cutoverEventCount: 1, cutoverPosition: 2 });
    store.close();
    vi.stubEnv("AMC_HOME", join(root, "different-amc-home"));
    store = openSessionEventStore(workspace, backend);
    store.appendSessionEvent(audit("start-in-different-home"));
    store.sealSession("start-in-different-home");
    expect(boundary(backend, store.readAllEvents())).toEqual({ status: "checked", cutoverEventCount: 3, cutoverPosition: 4 });
  } finally { store.close(); }
});

it.each(["sqlite", "jsonl"] as const)("seals on %s when the local cutover mark cannot be saved", backend => {
  const original = highWater.recordHighWater;
  vi.spyOn(highWater, "recordHighWater").mockImplementation((key, ...args) => {
    if (key.startsWith("session-seal-boundary:")) throw new Error("fixture checkpoint is unavailable");
    return original(key, ...args);
  });
  const store = openSessionEventStore(workspace, backend);
  try {
    store.startSession(start("unavailable-mark"));
    const sealed = store.sealSession("unavailable-mark");
    expect(decodeSessionSeal(sealed.sealSig)?.version).toBe(2);
    expect(store.readSessionRecord("unavailable-mark")?.session_seal_sig).toBe(sealed.sealSig);
    expect(boundary(backend, store.readAllEvents())).toEqual({ status: "unchecked" });
  } finally { store.close(); }
});

it.each(["sqlite", "jsonl"] as const)("seals on %s when the local cutover mark cannot be read", backend => {
  // Open authenticates existing state independently. Fail the checkpoint access after that preflight succeeds.
  const store = openSessionEventStore(workspace, backend);
  const original = highWater.readHighWater;
  vi.spyOn(highWater, "readHighWater").mockImplementation((key, ...args) => {
    if (key.startsWith("session-seal-boundary:")) throw new Error("fixture checkpoint is unreadable");
    return original(key, ...args);
  });
  try {
    store.startSession(start("unreadable-mark"));
    const sealed = store.sealSession("unreadable-mark");
    expect(decodeSessionSeal(sealed.sealSig)?.version).toBe(2);
    expect(store.readSessionRecord("unreadable-mark")?.session_seal_sig).toBe(sealed.sealSig);
    expect(() => boundary(backend, store.readAllEvents())).toThrow("fixture checkpoint is unreadable");
  } finally { store.close(); }
});

it("keeps unsigned seals literal and leaves both signed cutover marks absent", () => {
  vi.stubEnv("AMC_NO_SIGN", "1");
  const ledger = openLedger(workspace, { store: "unsigned" });
  try {
    ledger.startSession(start("unsigned-sqlite"));
    ledger.sealSession("unsigned-sqlite");
    expect(ledger.getAllSessions().find(record => record.session_id === "unsigned-sqlite")?.session_seal_sig).toBe("unsigned");
  } finally { ledger.close(); }
  const store = openSessionEventStore(workspace, "jsonl");
  try {
    store.startSession(start("unsigned-jsonl"));
    expect(store.sealSession("unsigned-jsonl").sealSig).toBe("unsigned");
  } finally { store.close(); }
  expect(boundary("sqlite", [])).toEqual({ status: "unchecked" });
  expect(boundary("jsonl", [])).toEqual({ status: "unchecked" });
});
