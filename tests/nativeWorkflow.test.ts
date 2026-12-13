import { readFileSync, statSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join, resolve } from "node:path";
import { expect, test } from "vitest";
import { listVerifiedUsers } from "../src/auth/authApi.js";
import { claimDueRun, dueSchedules, readSchedules, saveSchedules, scheduleStatus } from "../src/autonomy/scheduleStore.js";
import { openLedger } from "../src/ledger/ledger.js";
import { taskQueue } from "../src/studio/taskQueueStore.js";
import { verifyLeaseToken } from "../src/leases/leaseVerifier.js";
import { revokeLease } from "../src/leases/leaseStore.js";
import { publicTaskHttpFixture } from "./helpers/publicTaskHttpFixture.js";

type Fixture = Awaited<ReturnType<typeof publicTaskHttpFixture>>;
function definition(f: Fixture, kind: "timer" | "event" = "timer") {
  const owner = listVerifiedUsers(f.workspace).users.find(u => u.username === f.identities.owner!.username)!;
  return { id: "weekly-inventory", goal: "Summarize the fictional count of two grapes.", runAs: "default", maxRounds: 1,
    everyMs: 60_000, dispatch: { kind, ownerUserId: owner.userId, provider: "stub", maxTokens: 128,
      maxRuns: 1, expiresTs: Date.now() + 300_000 } };
}
function taskIds(f: Fixture): string[] {
  const ledger = openLedger(f.workspace, { readonly: true });
  try { return (ledger.db.prepare("SELECT task_id FROM task_queue").all() as { task_id: string }[]).map(row => row.task_id); }
  finally { ledger.close(); }
}
test("Studio owns only signed timer workflows, claims once after restart and ignores a rolled-back clock file", async () => {
  const f = await publicTaskHttpFixture("success", "sqlite", { detached: true, pinNewMonitor: true });
  try {
    const timer = definition(f), event = { ...definition(f, "event"), id: "approved-on-event" };
    saveSchedules(f.workspace, [timer, event]);
    const config = readSchedules(f.workspace);
    if (!config.ok) throw new Error(config.reason);
    const now = Date.now();
    expect(dueSchedules(f.workspace, now)).toHaveLength(0);
    expect(claimDueRun(f.workspace, timer.id, now, config.digest).ok).toBe(false);
    expect(claimDueRun(f.workspace, event.id, now, config.digest).ok).toBe(false);
    await f.restart();
    await expect.poll(() => taskIds(f).length, { timeout: 25_000, interval: 400 }).toBe(1);
    const id = taskIds(f)[0]!;
    const queue = taskQueue(f.workspace);
    await expect.poll(() => queue.read(id)?.state, { timeout: 55_000, interval: 700 }).toBe("NOT_CHECKABLE");
    const head = queue.read(id)!;
    expect(head.admission).toMatchObject({ scheduleId: timer.id, input: { prompt: timer.goal, maxTokens: 128, tools: "none", maxSteps: 1 } });
    expect(head.teardown).toBe("sealed");
    expect(head.attempt).toBe(1);
    await expect.poll(() => scheduleStatus(f.workspace, Date.now()).schedules[0]?.lastOutcome?.claimId).toBe(head.admission.occurrence);
    expect(f.history(head.sessionId!).events.filter(e => e.event_type === "request/header")).toHaveLength(1);
    const state = join(f.workspace, ".amc", "schedule-state.json");
    const bytes = readFileSync(state);
    writeFileSync(state, '{"schedules":{}}');
    await f.restart();
    await new Promise(done => setTimeout(done, 6500));
    expect(taskIds(f)).toEqual([id]);
    expect(queue.read(id)?.digest).toBe(head.digest);
    expect(scheduleStatus(f.workspace, Date.now()).interrupted).toHaveLength(0);
    writeFileSync(state, bytes);
  } finally { await f.close(); }
}, 130_000);

test("an event can only enqueue a signed fixed workflow with a dedicated, single-use lease", async () => {
  const f = await publicTaskHttpFixture("success", "sqlite", { detached: true, pinNewMonitor: true });
  try {
    const event = definition(f, "event");
    event.dispatch.maxRuns = 3;
    saveSchedules(f.workspace, [event]);
    const config = readSchedules(f.workspace);
    if (!config.ok) throw new Error(config.reason);
    const path = "/api/v1/triggers/" + event.id;
    function issue(index: number) {
      const file = join(f.root, "trigger-" + index);
      const output = execFileSync(process.execPath, [resolve("dist/cli.js"), "native-schedule", "trigger-key", event.id,
        "--expect-digest", config.ok ? config.digest : "", "--out", file], { cwd: f.workspace, encoding: "utf8", timeout: 40_000 });
      const token = readFileSync(file, "utf8").trim();
      expect(output).not.toContain(token);
      if (process.platform !== "win32") expect(statSync(file).mode & 0o777).toBe(0o600);
      const verified = verifyLeaseToken({ workspace: f.workspace, token, requiredScope: "workflow:trigger" });
      expect(verified.ok, verified.error).toBe(true);
      expect(verifyLeaseToken({ workspace: f.workspace, token }).ok).toBe(false);
      expect(verified.payload?.scopes).toEqual(["workflow:trigger"]);
      return { token, leaseId: verified.payload!.leaseId };
    }
    const post = async (token?: string, body?: unknown, suffix = "") => {
      const response = await fetch(f.base + path + suffix, { method: "POST", headers: {
        "content-type": "application/json", ...(token ? { "x-amc-lease": token } : {}) },
        ...(body ? { body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(15_000) });
      const text = await response.text();
      if (token) expect(text).not.toContain(token);
      return { status: response.status, text };
    };
    expect((await post()).status).toBe(401);
    expect((await f.request(path, { method: "POST" })).status).toBe(403);
    const denied = issue(1);
    revokeLease(f.workspace, denied.leaseId, "scripted denial");
    expect((await post(denied.token)).status).toBe(403);
    const lease = issue(2);
    expect((await post(lease.token, { prompt: "Change the task", tools: "workspace" })).status).toBe(400);
    expect((await post(lease.token, undefined, "?runAs=other")).status).toBe(400);
    expect((await post(lease.token, undefined, "-other")).status).toBe(403);
    expect(taskIds(f)).toEqual([]);
    const calls = await Promise.all([post(lease.token), post(lease.token)]);
    expect(calls.map(c => c.status), calls[0]!.text).toEqual([202, 202]);
    expect(calls[0]!.text).toBe(calls[1]!.text);
    expect(calls[0]!.text).not.toContain(event.goal);
    const id = taskIds(f)[0]!;
    expect(taskIds(f)).toHaveLength(1);
    const queue = taskQueue(f.workspace);
    await expect.poll(() => queue.read(id)?.state, { timeout: 60_000, interval: 500 }).toBe("NOT_CHECKABLE");
    const head = queue.read(id)!;
    expect(head.admission.input).toMatchObject({ tools: "none", prompt: event.goal, maxSteps: 1, maxTokens: 128 });
    expect(JSON.stringify(head)).not.toContain(lease.token);
    await f.restart();
    expect(await post(lease.token)).toEqual(calls[0]);
    expect(taskIds(f)).toEqual([id]);
    saveSchedules(f.workspace, [{ ...event, goal: "A new task needs newly signed permission." }]);
    expect((await post(lease.token)).status).toBe(403);
    expect(taskIds(f)).toEqual([id]);
  } finally { await f.close(); }
}, 150_000);
