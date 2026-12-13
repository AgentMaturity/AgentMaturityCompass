import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";
import { listVerifiedUsers } from "../src/auth/authApi.js";
import { claimDueRun, dueSchedules, readSchedules, saveSchedules, scheduleStatus } from "../src/autonomy/scheduleStore.js";
import { openLedger } from "../src/ledger/ledger.js";
import { taskQueue } from "../src/studio/taskQueueStore.js";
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
