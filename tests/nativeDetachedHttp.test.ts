import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";
import { checkReport } from "./helpers/checkedWork.js";
import { publicTaskHttpFixture } from "./helpers/publicTaskHttpFixture.js";
import { openLedger } from "../src/ledger/ledger.js";

const API = "/api/v1/native-tasks";
function expectNoDispatch(f: Awaited<ReturnType<typeof publicTaskHttpFixture>>, session: string) {
  expect(f.history(session).events.some(row => ["request/header", "turn/start", "tool/call"].includes(row.event_type))).toBe(false);
}

test.each([[false, false], [true, false], [false, true], [true, true]])(
  "a local owner can leave a task, restart Studio and see one sealed outcome with teardown (protected %s, after claim %s)", async (protectedLedger, afterClaim) => {
  const f = await publicTaskHttpFixture("success", "sqlite", { pinNewMonitor: true, detached: true, protectedLedger });
  try {
    const body = { ...f.input("List the two fictional items, grapes and lemons."), detached: true };
    const start = await f.request(API, { body });
    expect(start.status, JSON.stringify(start.body)).toBe(202);
    const task = start.body.data;
    expect(task.queue).toMatchObject({ state: "QUEUED", attempt: 0, teardown: null });
    // Stop while the worker is acquiring a writer, before there can be any provider request.
    if (afterClaim) await expect.poll(async () => (await f.poll(task.taskId)).task.queue?.state, { timeout: 15_000, interval: 30 }).toBe("CLAIMED");
    await f.restart();
    const paused = (await f.poll(task.taskId)).task;
    // An immediate restart can fall on either side of a claim. Only a signed deferral permits a second claim.
    const deferred = paused.queue?.reason === "START_DEFERRED";
    if (afterClaim) expect(deferred).toBe(true);
    if (deferred) {
      expect(paused.queue).toMatchObject({ state: "INTERRUPTED", attempt: 1 });
      expect(paused.sessionId).toBeTruthy();
      expectNoDispatch(f, paused.sessionId!);
    } else expect(paused.queue).toMatchObject({ state: "QUEUED", attempt: 0 });
    const attempt = deferred ? 2 : 1;
    const retry = await f.request(API, { body });
    expect(retry.body.data.taskId).toBe(task.taskId);
    expect((await f.request(API, { body: { ...body, prompt: "Something else" } })).status).toBe(409);
    expect((await f.request(API, { identity: "viewer", body: { ...f.input(), detached: true } })).status).toBe(403);
    expect((await f.request(f.taskPath(task.taskId), { identity: "other" })).status).toBe(404);
    await expect.poll(async () => (await f.poll(task.taskId)).task.queue?.state, { timeout: 55_000, interval: 500 }).toBe("NOT_CHECKABLE");
    const result = (await f.poll(task.taskId)).task;
    expect(result.queue).toMatchObject({ attempt, teardown: "sealed" });
    if (deferred) expect(result.sessionId).toBe(paused.sessionId);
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
    expect(history.events.filter(row => row.event_type === "request/header")).toHaveLength(1);
    expect(history.events.filter(row => row.event_type === "turn/end")).toHaveLength(1);
    const ledger = openLedger(f.workspace);
    try {
      const hint = ledger.db.prepare("SELECT * FROM task_queue WHERE task_id=?").get(task.taskId);
      expect(JSON.stringify(hint)).not.toContain("grapes");
      if (protectedLedger) expect(JSON.stringify(ledger.getAllEvents())).not.toContain("grapes");
      expect(hint).toMatchObject({ state: "NOT_CHECKABLE", attempt_round: attempt, session_id: result.sessionId });
      ledger.db.prepare("UPDATE task_queue SET state='QUEUED', attempt_round=0 WHERE task_id=?").run(task.taskId);
    } finally { ledger.close(); }
    await f.restart();
    expect((await f.poll(task.taskId)).task.queue).toMatchObject({ state: "NOT_CHECKABLE", attempt, teardown: "sealed" });
    expect((await f.control(task.taskId, "resume", 1)).status).toBe(409);
    expect((await f.request(API, { body })).body.data.sessionId).toBe(result.sessionId);
    expect(f.history(result.sessionId!).events.filter(row => row.event_type === "turn/end")).toHaveLength(1);
  } finally { await f.close(); }
}, 120_000);
test("an interactive task checks a receipt after two approvals with only the selected read tool", async () => {
  const f = await publicTaskHttpFixture("success", "sqlite", { pinNewMonitor: true, fileCheck: true });
  try {
    const body = { ...f.input("Review this fictional receipt.", true), toolNames: ["fs.read"] };
    const response = await f.request(API, { body });
    expect(response.status, JSON.stringify(response.body)).toBe(202);
    const task = await f.settle(response.body.data.taskId);
    expect(task, task.error ?? "").toMatchObject({ state: "idle", toolNames: ["fs.read"],
      validation: { status: "passed", checks: [{ id: "public", status: "passed" }] } });
    const reviews = f.observations.filter(row => String(row.path).includes("/approve?")).map(row => row.identity);
    expect(reviews).toEqual(["ada", "grace"]);
    const events = f.history(task.sessionId!).events;
    const checks = events.filter(row => row.event_type === "audit").map(row => JSON.parse(row.meta_json))
      .filter(meta => meta.kind === "native-validation" && meta.phase === "check-start");
    expect(checks).toMatchObject([{ toolName: "fs.read", checkId: "public", callId: task.validation.checks[0]!.callId }]);
    expect(events.filter(row => row.event_type === "tool/call")).toEqual([]);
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
    expect(start.toolNames).toContain("fs.read");
    const inspect = async () => (await f.poll(start.taskId)).task;
    await f.settle(start.taskId);
    await expect.poll(async () => (await inspect()).queue?.state, { timeout: 15_000, interval: 500 }).toBe("VERIFIED");
    expect((await inspect()).completion).toMatchObject({ status: "checks-passed", reason: "selected-checks" });
    const verdict = (await inspect()).queue?.verdict;
    expect(verdict).toMatchObject({ role: "verifier", scope: "file-digests", status: "passed",
      count: 1, claimed: expect.any(Boolean), fingerprint: expect.stringMatching(/^[a-f0-9]{64}$/) });
    await f.restart();
    expect((await inspect()).queue?.verdict).toEqual(verdict);
    expect((await inspect()).completion).toMatchObject({ status: "checks-passed", reason: "selected-checks" });
    expect(f.operator.effect()).toBeNull();
    const event = (await inspect()).queue!.eventId;
    const report = await checkReport(f.workspace, "default");
    expect(report).toMatchObject({ status: "checked", sample: { passed: 1, didNotPass: 0 }, model: { passed: 0, didNotPass: 0 },
      actionCounts: { completed: 1 }, verdicts: [{ eventId: event, scope: "file-digests", status: "passed" }],
      actions: [{ state: "completed", trust: "OBSERVED" }] });
    expect(report.verdicts[0].actionEventIds).toEqual([report.actions[0].eventId]);
    const ledger = openLedger(f.workspace);
    try {
      ledger.db.exec("DROP TRIGGER protect_evidence_immutable");
      expect(ledger.db.prepare("UPDATE evidence_events SET event_hash=? WHERE id=?").run("0".repeat(64), event).changes).toBe(1);
    } finally { ledger.close(); }
    const list = await f.request(API + "?agentId=default");
    expect(list.status).toBe(200);
    expect(list.body.data.tasks[0]).toMatchObject({ verification: "failed",
      completion: { status: "not-verified", reason: "missing-record" } });
  } finally { await f.close(); }
}, 120_000);

test("a different file gets a signed negative verdict even after approval on a protected ledger", async () => {
  const f = await publicTaskHttpFixture("success", "sqlite", { pinNewMonitor: true, detached: true, fileCheck: true, protectedLedger: true });
  try {
    writeFileSync(join(f.workspace, "workspace", "receipt.txt"), "different\n");
    const body = { ...f.input("Review the test receipt.", true), detached: true };
    const response = await f.request(API, { body });
    expect(response.status, JSON.stringify(response.body)).toBe(202);
    const { taskId } = response.body.data;
    const inspect = async () => (await f.poll(taskId)).task;
    await f.settle(taskId);
    await expect.poll(async () => (await inspect()).queue?.state, { timeout: 15_000, interval: 500 }).toBe("NOT_VERIFIED");
    const result = await inspect();
    expect({ reason: result.queue?.reason, validation: result.validation.status, verification: result.verification,
      error: result.error, completion: result.completion?.reason }).toMatchObject({ validation: "failed", reason: "CHECKS_UNCONFIRMED" });
    expect(result.queue?.verdict).toMatchObject({ role: "verifier", status: "did-not-pass", count: 1 });
    expect(result.completion?.status).not.toBe("checks-passed");
    const report = await checkReport(f.workspace, "default");
    expect(report).toMatchObject({ status: "checked", sample: { passed: 0, didNotPass: 1 },
      verdicts: [{ eventId: result.queue!.eventId, status: "did-not-pass" }], actionCounts: { completed: 1 } });
    expect(f.operator.effect()).toBeNull();
  } finally { await f.close(); }
}, 120_000);

test("cancelling a paused first dispatch prevents any model request, even after another restart", async () => {
  const f = await publicTaskHttpFixture("success", "sqlite", { pinNewMonitor: true, detached: true });
  try {
    const body = { ...f.input("Describe the fictional orchard."), detached: true };
    const { taskId } = (await f.request(API, { body })).body.data;
    const queue = async () => (await f.poll(taskId)).task.queue;
    await expect.poll(async () => (await queue())?.state, { timeout: 15_000, interval: 30 }).toBe("CLAIMED");
    await f.restart();
    const paused = (await f.poll(taskId)).task;
    expect(paused.queue).toMatchObject({ state: "INTERRUPTED", reason: "START_DEFERRED" });
    expect((await f.control(taskId, "cancel", 1)).status).toBe(202);
    await expect.poll(queue, { timeout: 15_000, interval: 250 }).toMatchObject({
      state: "CANCELLED", reason: "OWNER_CANCELLED", teardown: "released", attempt: 1
    });
    await f.restart();
    expect((await f.request(API, { body })).body.data.taskId).toBe(taskId);
    expect((await queue())?.state).toBe("CANCELLED");
    expectNoDispatch(f, paused.sessionId!);
  } finally { await f.close(); }
}, 90_000);
