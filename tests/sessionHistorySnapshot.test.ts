import { appendFileSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { openLedger } from "../src/ledger/ledger.js";
import { openSessionEventStore } from "../src/persistence/openSessionEventStore.js";
import { SessionHistoryLimit, withSessionHistorySnapshot } from "../src/session/sessionEventHistory.js";
import { searchSessionSubjects } from "../src/session/sessionSubjectSearch.js";
import { sha256Hex } from "../src/utils/hash.js";
import { AGENT_ENV_MARKERS } from "../src/vault/operatorContext.js";
import { lockVault } from "../src/vault/vault.js";
import { initWorkspace } from "../src/workspace.js";

const SESSION_ID = "snapshot-fixture";
const LIMITS = { maxRowBytes: 64 * 1024, maxSessions: 16, maxFileBytes: 32 * 1024 * 1024 };

let workspace: string;

beforeEach(() => {
  vi.stubEnv("AMC_NO_SIGN", undefined);
  vi.stubEnv("AMC_SESSION_STORE", undefined);
  workspace = realpathSync(mkdtempSync(join(tmpdir(), "amc-history-snapshot-")));
  initWorkspace({ workspacePath: workspace, agentId: "default", trustBoundaryMode: "isolated", witnessing: false });
});

afterEach(() => {
  lockVault(workspace);
  vi.unstubAllEnvs();
  rmSync(workspace, { recursive: true, force: true });
});

function append(backend: "sqlite" | "jsonl", sessionId = SESSION_ID, value = "metadata fixture") {
  const store = openSessionEventStore(workspace, backend);
  try {
    store.startSession({ sessionId, runtime: "unknown", binaryPath: "fixture", binarySha256: sha256Hex("fixture") });
    const entry = store.appendSessionEvent({ sessionId, runtime: "unknown", eventType: "audit", meta: { fixture: value } });
    store.sealSession(sessionId);
    return entry.id;
  } finally { store.close(); }
}

test.each(["sqlite", "jsonl"] as const)("visits %s event and lifecycle rows from the same snapshot", backend => {
  const eventId = append(backend);
  const result = withSessionHistorySnapshot(workspace, LIMITS, snapshot => {
    const events: string[] = [], records: string[] = [];
    const stats = snapshot.visitEvents(row => { events.push(row.id); });
    snapshot.visitSessionRecords(record => { records.push(record.session_id); });
    return { events, records, stats };
  });
  expect(result).toEqual({ events: [eventId], records: [SESSION_ID], stats: { peakEventRows: 1 } });
});

test.each(["sqlite", "jsonl"] as const)("refuses callback results when %s changes before finish", backend => {
  const eventId = append(backend);
  const seen: string[] = [];
  expect(() => withSessionHistorySnapshot(workspace, LIMITS, snapshot => {
    snapshot.visitEvents(row => {
      seen.push(row.id);
      if (backend === "sqlite") append("sqlite", "concurrent-fixture");
      else appendFileSync(join(workspace, ".amc/jsonl/events.jsonl"), "\n");
    });
    return "provisional callback result";
  })).toThrow(expect.objectContaining({ code: "CHANGED" }));
  expect(seen).toEqual([eventId]);
});

test("refuses callback results when a signing key change begins before finish", () => {
  append("sqlite");
  expect(() => withSessionHistorySnapshot(workspace, LIMITS, snapshot => {
    snapshot.visitEvents(() => {});
    appendFileSync(join(workspace, ".amc/keys/keyset.pending.json"), "{}");
    return "provisional callback result";
  })).toThrow(expect.objectContaining({ code: "CHANGED" }));
});

test.each(["sqlite", "jsonl"] as const)("refuses an oversized %s row before delivering it", backend => {
  append(backend, SESSION_ID, "x".repeat(12 * 1024));
  const visit = vi.fn();
  expect(() => withSessionHistorySnapshot(workspace, { ...LIMITS, maxRowBytes: 4096 }, snapshot => snapshot.visitEvents(visit)))
    .toThrow(SessionHistoryLimit);
  expect(visit).not.toHaveBeenCalled();
});

test.each(["sqlite", "jsonl"] as const)("checks the %s lifecycle count before delivering events", backend => {
  append(backend, SESSION_ID, "first");
  append(backend, "later-fixture", "second");
  const visit = vi.fn();
  expect(() => withSessionHistorySnapshot(workspace, { ...LIMITS, maxSessions: 1 }, snapshot => snapshot.visitEvents(visit)))
    .toThrow(SessionHistoryLimit);
  expect(visit).not.toHaveBeenCalled();
});

test("keeps full JSONL lifecycle validation even for sessions with no events", () => {
  append("jsonl");
  const badSeal = { op: "seal", session_id: "unreferenced-fixture", ended_ts: 1,
    session_final_event_hash: sha256Hex("fixture"), session_seal_sig: "fixture" };
  appendFileSync(join(workspace, ".amc/jsonl/sessions.jsonl"), JSON.stringify(badSeal) + "\n");
  expect(() => withSessionHistorySnapshot(workspace, LIMITS, snapshot => {
    snapshot.visitEvents(() => {});
    snapshot.visitSessionRecords(() => {});
  })).toThrow("seal for unstarted session");
});

function forgeRecordOnlySeal(backend: "sqlite" | "jsonl", sessionId: string): void {
  const signature = Buffer.alloc(64).toString("base64");
  if (backend === "sqlite") {
    const ledger = openLedger(workspace);
    try {
      // Corrupt only the seal in this disposable fixture. The event chain is untouched.
      ledger.db.exec("DROP TRIGGER protect_sessions_sealed_immutable");
      expect(ledger.db.prepare("UPDATE sessions SET session_seal_sig = ? WHERE session_id = ?")
        .run(signature, sessionId).changes).toBe(1);
    } finally { ledger.close(); }
    return;
  }
  const path = join(workspace, ".amc/jsonl/sessions.jsonl");
  const records = readFileSync(path, "utf8").split("\n").filter(Boolean)
    .map(line => JSON.parse(line) as { op: string; session_id: string; session_seal_sig?: string });
  const seal = records.find(record => record.op === "seal" && record.session_id === sessionId);
  expect(seal).toBeDefined();
  const changed = records.map(record => JSON.stringify(record === seal ? { ...record, session_seal_sig: signature } : record));
  writeFileSync(path, changed.join("\n") + "\n");
}

function appendRecordOnly(backend: "sqlite" | "jsonl"): string {
  const sessionId = "record-only-fixture";
  const store = openSessionEventStore(workspace, backend);
  try {
    store.startSession({ sessionId, runtime: "unknown", binaryPath: "fixture", binarySha256: sha256Hex("fixture") });
    store.sealSession(sessionId);
    return sessionId;
  } finally { store.close(); }
}

function runAsPerson(): void {
  for (const marker of AGENT_ENV_MARKERS) vi.stubEnv(marker, undefined);
  vi.stubEnv("AMC_EXPECTED_MONITOR_FINGERPRINT", undefined);
  vi.stubGlobal("process", Object.create(process, { stdin: { value: { isTTY: true } } }));
}

test.each(["sqlite", "jsonl"] as const)("refuses %s search for a forged seal on a session with no events", backend => {
  runAsPerson();
  try {
    const eventId = append(backend, SESSION_ID, "subject regression marker");
    const recordOnly = appendRecordOnly(backend);
    const search = () => searchSessionSubjects(workspace, ["subject regression marker"], undefined, 30_000);
    expect(search()).toMatchObject({ complete: true, hits: [{ eventId }] });
    forgeRecordOnlySeal(backend, recordOnly);
    expect(search()).toMatchObject({ complete: false, hits: [], omissions: ["history-unverified"] });
  } finally { vi.unstubAllGlobals(); }
});

test.each(["sqlite", "jsonl"] as const)("checks the lifecycle before refusing a %s store with no events", backend => {
  runAsPerson();
  try {
    appendRecordOnly(backend);
    expect(searchSessionSubjects(workspace, ["subject regression marker"], undefined, 30_000)).toMatchObject({
      complete: false, hits: [], rowsChecked: 0, sessionsChecked: 1, omissions: ["history-unverified"]
    });
  } finally { vi.unstubAllGlobals(); }
});
