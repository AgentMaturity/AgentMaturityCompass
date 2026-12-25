import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { decideApprovalForIntent } from "../../src/approvals/approvalEngine.js";
import { initUsersConfig } from "../../src/auth/authApi.js";
import { activateKillSwitch } from "../../src/runtime/killSwitch.js";
import { createNativeTaskService } from "../../src/studio/nativeTaskService.js";
import type { NativeTaskActor, NativeTaskService, NativeTaskStart } from "../../src/studio/nativeTaskTypes.js";
import { taskQueue, queueTerminal } from "../../src/studio/taskQueueStore.js";
import { loadSessionEventHistory } from "../../src/sdk/nativeAgentClient.js";
import { lockVault } from "../../src/vault/vault.js";
import { validationOperatorFixture } from "../helpers/nativeValidationOperator.js";
import { pinWorkspaceMonitor } from "../helpers/trustContext.js";

// Only the two separate Node programs need their built paths when Studio itself runs from source.
vi.mock("node:url", async original => {
  const url = await original<typeof import("node:url")>();
  const path = await import("node:path");
  return { ...url, fileURLToPath: (...args: Parameters<typeof url.fileURLToPath>) => {
    const file = url.fileURLToPath(...args);
    for (const name of ["amc.js", "reply-checker.cjs"]) {
      if (file === path.resolve("src", name)) return path.resolve("dist", name);
    }
    return file;
  } };
});

const LOADED_MS = 120_000;
// For a test that waits for a background task to end. One wait may take 90 seconds, and the restart test has three.
const WAITING_MS = 300_000;
let root: string, workspace: string, service: NativeTaskService, actor: NativeTaskActor;
let operator: ReturnType<typeof validationOperatorFixture>;

function open(enabled = true) {
  return createNativeTaskService({ workspace, validationConfig: operator.checks,
    environment: { ...process.env, AMC_DETACHED_TASKS: enabled ? "1" : "0", AMC_UNSAFE_UNCONFINED_SHELL: "0" } });
}

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "amc-supervisor-")));
  workspace = join(root, "workspace");
  const home = join(root, "home");
  mkdirSync(home, { mode: 0o700 });
  vi.stubEnv("HOME", home);
  vi.stubEnv("AMC_HOME", home);
  vi.stubEnv("AMC_CREDENTIALS_FILE", join(home, "credentials.yaml"));
  vi.stubEnv("AMC_CONTROL_CHECKPOINT_DIR", join(root, "checkpoints"));
  vi.stubEnv("AMC_SESSION_STORE", undefined);
  vi.stubEnv("AMC_NO_SIGN", "0");
  operator = validationOperatorFixture(workspace, "success", true);
  pinWorkspaceMonitor(workspace);
  const { owner } = initUsersConfig({ workspace, username: "fixture-owner", password: randomUUID() });
  actor = { principalId: "session:LOCAL_USER:" + owner.userId, agentId: "default", demo: false };
  service = open();
}, LOADED_MS);

afterEach(async () => {
  try { await service?.close(); }
  finally {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    lockVault(workspace);
    rmSync(root, { recursive: true, force: true });
  }
}, LOADED_MS);

function input(): NativeTaskStart {
  return { clientRequestId: randomUUID(), agentId: "default", provider: "stub", tools: "none",
    prompt: "Describe the fictional orchard.", maxTokens: 128, maxSteps: 3, detached: true };
}
const view = (id: string) => service.poll(actor, id).task;
async function settled(id: string) {
  const queue = taskQueue(workspace);
  await expect.poll(() => queueTerminal(queue.read(id)!.state), { timeout: 90_000, interval: 400 }).toBe(true);
  return view(id);
}

test("only an owner may queue work, and manual controls cannot take over an admitted task", async () => {
  expect((await service.configuration(actor)).detachedAvailable).toBe(true);
  for (const other of [{ ...actor, demo: true }, { ...actor, principalId: "session:LOCAL_USER:absent" }]) {
    await expect(service.start(other, input())).rejects.toMatchObject({ code: "NATIVE_DETACHED_REFUSED" });
  }
  const { taskId } = await service.start(actor, input());
  const blocked = { code: "NATIVE_DETACHED_CONTROL" };
  await expect(service.resume(actor, taskId, 1)).rejects.toMatchObject(blocked);
  await expect(service.release(actor, taskId, 1, "end-permission")).rejects.toMatchObject(blocked);
  await expect(service.verify(actor, taskId, 1)).rejects.toMatchObject(blocked);
  await expect(service.steer(actor, taskId, { expectedRevision: 1, text: "Stop" })).rejects.toMatchObject(blocked);
  await expect(service.turn(actor, taskId, { expectedRevision: 1, prompt: "Again", clientRequestId: randomUUID() })).rejects.toMatchObject(blocked);
  await expect(service.resume({ ...actor, thisComputer: true }, taskId, 1)).rejects.toMatchObject({ code: "NATIVE_TASK_NOT_FOUND" });
  expect(() => service.archive(actor, taskId, 1)).toThrow(/Studio controls/);
  expect(() => service.cancel(actor, taskId, 2)).toThrow(/Refresh/);
  expect(service.cancel(actor, taskId, 1).queue).toMatchObject({ state: "CANCELLED", reason: "OWNER_CANCELLED", teardown: "not-started" });
  expect(service.cancel(actor, taskId, 1).queue?.attempt).toBe(0);
  expect(service.list(actor)).toMatchObject([{ taskId, canResume: false }]);
}, LOADED_MS);

test("closing during the first claim releases its writer and a restart sends the prompt exactly once", async () => {
  const body = input();
  const { taskId } = await service.start(actor, body);
  const queue = taskQueue(workspace);
  await expect.poll(() => queue.read(taskId)?.state, { timeout: 30_000, interval: 25 }).toBe("CLAIMED");
  await service.close();
  const paused = queue.read(taskId)!;
  expect(paused).toMatchObject({ state: "INTERRUPTED", reason: "START_DEFERRED", attempt: 1 });
  const history = () => loadSessionEventHistory({ workspace, sessionId: paused.sessionId!, agentId: "default" });
  expect(history().events.some(e => e.event_type === "request/header")).toBe(false);
  service = open();
  expect((await service.start(actor, body)).taskId).toBe(taskId);
  expect(await settled(taskId)).toMatchObject({ state: "closed", sessionId: paused.sessionId,
    queue: { state: "NOT_CHECKABLE", teardown: "sealed", attempt: 2, reason: "NO_CHECKS" } });
  expect(history().events.filter(e => e.event_type === "request/header")).toHaveLength(1);
}, WAITING_MS);

test.each([true, false])("a detached check records the separate file verdict when the receipt matches = %s", async match => {
  if (!match) writeFileSync(join(workspace, "workspace", "receipt.txt"), "different\n");
  const { taskId } = await service.start(actor, { ...input(), tools: "workspace", toolsDigest: operator.toolsDigest,
    validation: { configSha256: operator.sha256, checkIds: ["public"] } });
  const decided = new Set<string>();
  await vi.waitFor(() => {
    const task = view(taskId);
    for (const approval of task.approvals) {
      if (decided.has(approval.approvalRequestId)) continue;
      expect(approval.toolName).toBe("fs.read");
      for (const username of ["fixture-first", "fixture-second"]) {
        decideApprovalForIntent({ workspace, agentId: actor.agentId, approvalId: approval.approvalRequestId,
          decision: "APPROVED", mode: "EXECUTE", reviewerAuthentication: "authenticated",
          reason: "Automated file check fixture", username, userId: username, userRoles: ["APPROVER"] });
      }
      decided.add(approval.approvalRequestId);
    }
    expect(queueTerminal(task.queue!.state)).toBe(true);
  }, { interval: 250, timeout: 90_000 });
  const result = view(taskId);
  expect(result.queue, result.queue?.reason ?? "file verdict").toMatchObject({ state: match ? "VERIFIED" : "NOT_VERIFIED", teardown: "sealed",
    verdict: { role: "verifier", status: match ? "passed" : "did-not-pass", count: 1 } });
  expect(result.completion?.status === "checks-passed").toBe(match);
  await service.close();
  service = open(false);
  expect(view(taskId).queue?.verdict).toEqual(result.queue?.verdict);
  await expect(service.start(actor, input())).rejects.toMatchObject({ code: "NATIVE_DETACHED_REFUSED" });
}, WAITING_MS);

test("a replacement copies only the chosen prefix, carries the title and deduplicates retries", async () => {
  const { detached: _detached, ...chat } = input();
  const { taskId } = await service.start(actor, chat);
  await expect.poll(() => view(taskId).state, { timeout: 60_000 }).toBe("idle");
  service.title(actor, taskId, { title: "Orchard" });
  const request = { clientRequestId: randomUUID(), expectedRevision: 1, words: true as const, upTo: 0, replaces: true as const };
  const fork = (changes: object = {}) => service.fork(actor, taskId, { ...request, ...changes });
  await expect(fork({ upTo: 2 })).rejects.toMatchObject({ code: "NATIVE_FORK_UP_TO" });
  await expect(fork({ upTo: -1 })).rejects.toMatchObject({ code: "NATIVE_INPUT_INVALID" });
  expect(service.list(actor)).toHaveLength(1);
  const next = await fork();
  expect(next).toMatchObject({ state: "idle", forkedFrom: taskId, title: "Orchard" });
  expect(service.poll(actor, next.taskId).events.filter(e => e.kind === "user")).toHaveLength(0);
  expect(view(taskId).continuedBy).toBe(next.taskId);
  expect((await fork()).taskId).toBe(next.taskId);
  await expect(fork({ upTo: 1 })).rejects.toMatchObject({ code: "NATIVE_REQUEST_CONFLICT" });
  await expect(fork({ clientRequestId: randomUUID() })).rejects.toMatchObject({ code: "NATIVE_TASK_CONTINUED" });
  const copy = await fork({ clientRequestId: randomUUID(), replaces: undefined, upTo: 1 });
  expect(service.poll(actor, copy.taskId).events.filter(e => e.kind === "user")).toMatchObject([{ text: chat.prompt }]);
}, LOADED_MS);

test("restart retires exhausted claims, refuses an unproven deferral and honors a stop with dispatch off", async () => {
  await service.close();
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  const queue = taskQueue(workspace);
  const stage = async (attempts: number, reason: string) => {
    const { taskId } = await service.start(actor, input());
    let head = queue.read(taskId)!;
    for (let n = 0; n < attempts; n++) {
      head = queue.advance(queue.advance(head, "CLAIMED"), "INTERRUPTED", { reason });
    }
    return taskId;
  };
  let exhausted: string, deferred: string, stopping: string;
  try {
    service = open();
    exhausted = await stage(3, "WORKER_INTERRUPTED");
    deferred = await stage(1, "START_DEFERRED");
    stopping = await stage(1, "WORKER_INTERRUPTED");
    expect(service.cancel(actor, stopping, 1).queue?.state).toBe("CANCELLING");
    await service.close();
  } finally { vi.useRealTimers(); }

  service = open(false);
  expect((await settled(stopping)).queue).toMatchObject({ state: "CANCELLED", reason: "OWNER_CANCELLED", teardown: "not-started" });
  expect(view(exhausted).queue?.state).toBe("INTERRUPTED");
  await service.close();
  service = open();
  expect((await settled(exhausted)).queue).toMatchObject({ state: "DEAD_LETTER", reason: "ATTEMPTS_EXHAUSTED", attempt: 3 });
  expect((await settled(deferred)).queue).toMatchObject({ state: "FAILED", reason: "START_REFUSED", teardown: "not-started" });
}, WAITING_MS);

/** Queues work while nothing dispatches it, then changes what a later start will find. */
async function whilePaused<T>(change: () => Promise<T>): Promise<T> {
  await service.close();
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  try {
    service = open();
    const result = await change();
    await service.close();
    return result;
  } finally { vi.useRealTimers(); }
}

test("a stop switch refuses new background work and ends what already waits before its prompt is sent", async () => {
  const taskId = await whilePaused(async () => {
    const waiting = await service.start(actor, input());
    await activateKillSwitch({ workspace, issuedBy: "fixture-owner", scope: { kind: "provider", id: "stub" }, mode: "stop_all", reason: "Fixture stop", incidentId: null });
    return waiting.taskId;
  });
  service = open();
  await expect(service.start(actor, input())).rejects.toMatchObject({ code: "NATIVE_DETACHED_REFUSED", message: "A stop switch prevents this task from running." });
  expect(await settled(taskId)).toMatchObject({ sessionId: null, queue: { state: "CANCELLED", reason: "AUTHORITY_REVOKED", teardown: "not-started", attempt: 0 } });
}, WAITING_MS);

test("an owner's stop during startup reaches the program before the prompt does", async () => {
  const { taskId } = await service.start(actor, input()), queue = taskQueue(workspace);
  // Looked at and stopped in one step, so the claim is still current.
  await vi.waitFor(() => {
    expect(queue.read(taskId)?.state).toBe("CLAIMED");
    expect(service.cancel(actor, taskId, 1).queue?.state).toBe("CANCELLING");
  }, { timeout: 30_000, interval: 25 });
  const { queue: end, sessionId } = await settled(taskId);
  expect(end).toMatchObject({ state: "CANCELLED", reason: "OWNER_CANCELLED", attempt: 1 });
  if (sessionId) expect(loadSessionEventHistory({ workspace, sessionId, agentId: "default" }).events.some(e => e.event_type === "request/header")).toBe(false);
  expect(service.title(actor, taskId, { title: "Stopped orchard" })).toMatchObject({ title: "Stopped orchard", canResume: false, queue: { state: "CANCELLED" } });
}, WAITING_MS);

test("a background task whose signed history was changed is shown as failed and never dispatched", async () => {
  const taskId = await whilePaused(async () => (await service.start(actor, input())).taskId);
  const db = new Database(join(workspace, ".amc", "evidence.sqlite"));
  try {
    for (const { name } of db.prepare("SELECT name FROM sqlite_master WHERE type = 'trigger'").all() as { name: string }[]) db.exec(`DROP TRIGGER "${name}"`);
    expect(db.prepare("UPDATE evidence_events SET writer_sig = '00' WHERE session_id LIKE ?").run(`%${taskId}%`).changes).toBeGreaterThan(0);
  } finally { db.close(); }
  const warned = vi.spyOn(process.stderr, "write").mockReturnValue(true);
  service = open();
  await expect.poll(() => warned.mock.calls.filter(([line]) => String(line).includes("queue record is unavailable")).length, { timeout: 30_000, interval: 200 }).toBe(1);
  expect(service.list(actor)).toMatchObject([{ taskId, state: "failed", canResume: false, sessionId: null, verification: "failed",
    error: "The signed background history is unavailable. Check retention and evidence before continuing." }]);
  expect(() => view(taskId)).toThrow();
}, LOADED_MS);
