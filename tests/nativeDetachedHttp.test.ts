import { expect, test } from "vitest";
import { publicTaskHttpFixture } from "./helpers/publicTaskHttpFixture.js";
import { openLedger } from "../src/ledger/ledger.js";

const API = "/api/v1/native-tasks";
test.each([false, true])("a local owner can leave a task, restart Studio and see one sealed outcome with teardown (protected %s)", async protectedLedger => {
  const f = await publicTaskHttpFixture("success", "sqlite", { pinNewMonitor: true, detached: true, protectedLedger });
  try {
    const body = { ...f.input("List the two fictional items, grapes and lemons."), detached: true };
    const start = await f.request(API, { body });
    expect(start.status, JSON.stringify(start.body)).toBe(202);
    const task = start.body.data;
    expect(task.queue).toMatchObject({ state: "QUEUED", attempt: 0, teardown: null });
    await f.restart();
    const retry = await f.request(API, { body });
    expect(retry.body.data.taskId).toBe(task.taskId);
    expect((await f.request(API, { body: { ...body, prompt: "Something else" } })).status).toBe(409);
    expect((await f.request(API, { identity: "viewer", body: { ...f.input(), detached: true } })).status).toBe(403);
    expect((await f.request(f.taskPath(task.taskId), { identity: "other" })).status).toBe(404);
    await expect.poll(async () => (await f.poll(task.taskId)).task.queue?.state, { timeout: 55_000, interval: 500 }).toBe("NOT_CHECKABLE");
    const result = (await f.poll(task.taskId)).task;
    expect(result.queue).toMatchObject({ attempt: 1, teardown: "sealed" });
    expect(result.state).toBe("closed");
    expect(result.turnEndReason).toBe("complete");
    expect(result.completion).toMatchObject({ status: "not-checkable", reason: "no-checks" });
    expect(result.canResume).toBe(false);
    const page = await f.request(f.taskPath(task.taskId) + "&limit=100");
    expect(page.status, JSON.stringify(page.body)).toBe(200);
    expect(page.body.data.events.some((event: { kind: string }) => event.kind === "assistant")).toBe(true);
    const verified = await f.control(task.taskId, "verify", 1);
    expect(verified.status, JSON.stringify(verified.body)).toBe(200);
    expect(verified.body.data.verification, verified.body.data.error).toBe("externally-anchored");
    const history = f.history(result.sessionId!);
    expect(history.sealed).toBe(true);
    expect(history.events.filter(row => row.event_type === "turn/end")).toHaveLength(1);
    const ledger = openLedger(f.workspace);
    try {
      const hint = ledger.db.prepare("SELECT * FROM task_queue WHERE task_id=?").get(task.taskId);
      expect(JSON.stringify(hint)).not.toContain("grapes");
      if (protectedLedger) expect(JSON.stringify(ledger.getAllEvents())).not.toContain("grapes");
      expect(hint).toMatchObject({ state: "NOT_CHECKABLE", attempt_round: 1, session_id: result.sessionId });
      ledger.db.prepare("UPDATE task_queue SET state='QUEUED', attempt_round=0 WHERE task_id=?").run(task.taskId);
    } finally { ledger.close(); }
    await f.restart();
    expect((await f.poll(task.taskId)).task.queue).toMatchObject({ state: "NOT_CHECKABLE", attempt: 1, teardown: "sealed" });
    expect((await f.control(task.taskId, "resume", 1)).status).toBe(409);
    expect((await f.request(API, { body })).body.data.sessionId).toBe(result.sessionId);
    expect(f.history(result.sessionId!).events.filter(row => row.event_type === "turn/end")).toHaveLength(1);
  } finally { await f.close(); }
}, 120_000);
test("a single governed read qualifies a pinned file only after detached verification", async () => {
  const f = await publicTaskHttpFixture("success", "sqlite", { pinNewMonitor: true, detached: true, fileCheck: true });
  try {
    const body = { ...f.input("Review the test receipt.", true), detached: true };
    const response = await f.request(API, { body });
    expect(response.status, JSON.stringify(response.body)).toBe(202);
    const start = response.body.data;
    expect(start.completion.status).not.toBe("checks-passed");
    const inspect = async () => (await f.poll(start.taskId)).task;
    await f.settle(start.taskId);
    await expect.poll(async () => (await inspect()).queue?.state, { timeout: 15_000, interval: 500 }).toBe("VERIFIED");
    expect((await inspect()).completion).toMatchObject({ status: "checks-passed", reason: "selected-checks" });
    await f.restart();
    expect((await inspect()).completion).toMatchObject({ status: "checks-passed", reason: "selected-checks" });
    expect(f.operator.effect()).toBeNull();
  } finally { await f.close(); }
}, 120_000);
