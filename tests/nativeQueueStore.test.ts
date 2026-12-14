import { randomUUID } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { initWorkspace } from "../src/workspace.js";
import { openLedger } from "../src/ledger/ledger.js";
import { lockVault } from "../src/vault/vault.js";
import { taskQueue } from "../src/studio/taskQueueStore.js";
import { nativeTaskId } from "../src/studio/nativeTaskDescriptors.js";

let workspace: string;
const owner = "session:LOCAL_USER:fixture";
const input = () => ({ agentId: "default", provider: "stub" as const, tools: "none" as const,
  clientRequestId: randomUUID(), prompt: "Private fictional example 3012", detached: true as const });
beforeEach(() => {
  vi.stubEnv("AMC_VAULT_PASSPHRASE", "queue-test-only-local");
  workspace = mkdtempSync(join(tmpdir(), "amc-native-queue-"));
  vi.stubEnv("AMC_HOME", join(workspace, "fixture-home"));
  initWorkspace({ workspacePath: workspace, trustBoundaryMode: "isolated" });
});
afterEach(() => { lockVault(workspace); vi.unstubAllEnvs(); });

test("only a signed queue head can change the pending task, even after a stale index or a lost acknowledgement", () => {
  const first = taskQueue(workspace), second = taskQueue(workspace), body = input();
  const queued = first.accept(owner, body);
  const id = nativeTaskId(owner, body.clientRequestId);
  expect(queued.taskId).toBe(id);
  const retry = second.accept(owner, body);
  expect(retry.digest).toBe(queued.digest);
  expect(() => first.accept(owner, { ...body, prompt: "a changed purpose" })).toThrow(/different/i);
  expect(() => first.advance(queued, "VERIFIED", { teardown: "sealed" })).toThrow(/transition/i);
  const claimed = first.advance(queued, "CLAIMED");
  expect(() => first.advance(claimed, "VERIFIED", { teardown: "sealed" })).toThrow(/authenticate/i);
  expect(claimed.attempt).toBe(1);
  expect(() => second.advance(retry, "CLAIMED")).toThrow(/changed/i);
  const ledger = openLedger(workspace);
  try {
    const { db } = ledger;
    expect(() => ledger.startSession({ sessionId: "task-queue-" + id + "-2", runtime: "unknown",
      binaryPath: "amc-task-queue", binarySha256: "amc-task-queue" })).toThrow(/TASK_QUEUE_SESSION_RESERVED/);
    db.prepare("DELETE FROM task_queue WHERE task_id=?").run(id);
    expect(second.read(id, true)?.digest).toBe(claimed.digest);
    const repaired = db.prepare("SELECT * FROM task_queue WHERE task_id=?").get(id);
    expect(repaired).toMatchObject({ state: "CLAIMED", head_seq: 1, attempt_round: 1 });
    expect(JSON.stringify(repaired)).not.toContain(body.prompt);
    expect(() => first.advance(claimed, "FAILED")).toThrow(/teardown/i);
    const done = first.advance(claimed, "FAILED", { teardown: "not-started", reason: "START_REFUSED" });
    expect(() => first.advance(done, "CLAIMED")).toThrow(/transition/i);
    expect(ledger.getAllEvents().filter(e => e.session_id.startsWith("task-queue-"))).toHaveLength(3);
    expect(first.read(id)?.state).toBe("FAILED");
  } finally { ledger.close(); }
});
test("a surviving queued admission cannot overwrite a missing stop between two signed ledger rows", () => {
  const queue = taskQueue(workspace), head = queue.accept(owner, input());
  const stop = queue.advance(head, "CANCELLING", { reason: "OWNER_CANCELLED" });
  queue.accept(owner, input());
  const ledger = openLedger(workspace);
  try {
    const db = ledger.db;
    db.exec("DROP TRIGGER no_delete_evidence; DROP TRIGGER no_delete_sessions");
    const removed = db.prepare("DELETE FROM evidence_events WHERE id=? RETURNING session_id").get(stop.eventId) as { session_id: string };
    db.prepare("DELETE FROM sessions WHERE session_id=?").run(removed.session_id);
    expect(() => queue.read(head.taskId, true)).toThrow(/authenticate/i);
    expect(() => queue.advance(head, "CLAIMED")).toThrow(/authenticate/i);
  } finally { ledger.close(); }
});
test("a substituted audit hash cannot authorize dispatch or index repair", () => {
  const queue = taskQueue(workspace), head = queue.accept(owner, input());
  const ledger = openLedger(workspace);
  try {
    ledger.db.exec("DROP TRIGGER protect_evidence_immutable");
    ledger.db.prepare("UPDATE evidence_events SET event_hash=? WHERE id=?").run("0".repeat(64), head.eventId);
    expect(() => queue.read(head.taskId, true)).toThrow(/authenticate/i);
    expect(() => queue.advance(head, "CLAIMED")).toThrow(/authenticate/i);
    expect(ledger.db.prepare("SELECT state FROM task_queue WHERE task_id=?").get(head.taskId)).toEqual({ state: "QUEUED" });
  } finally { ledger.close(); }
});
