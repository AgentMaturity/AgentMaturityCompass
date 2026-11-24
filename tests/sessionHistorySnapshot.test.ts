import { appendFileSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { openSessionEventStore } from "../src/persistence/openSessionEventStore.js";
import { SessionHistoryLimit, withSessionHistorySnapshot } from "../src/session/sessionEventHistory.js";
import { sha256Hex } from "../src/utils/hash.js";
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
    snapshot.visitSessionRecords(new Set([SESSION_ID]), record => { records.push(record.session_id); });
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

test("keeps full JSONL lifecycle validation even for sessions outside the requested records", () => {
  append("jsonl");
  const badSeal = { op: "seal", session_id: "unreferenced-fixture", ended_ts: 1,
    session_final_event_hash: sha256Hex("fixture"), session_seal_sig: "fixture" };
  appendFileSync(join(workspace, ".amc/jsonl/sessions.jsonl"), JSON.stringify(badSeal) + "\n");
  expect(() => withSessionHistorySnapshot(workspace, LIMITS, snapshot => {
    snapshot.visitEvents(() => {});
    snapshot.visitSessionRecords(new Set([SESSION_ID]), () => {});
  })).toThrow("seal for unstarted session");
});
