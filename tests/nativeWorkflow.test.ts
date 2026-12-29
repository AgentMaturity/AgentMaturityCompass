import { readFileSync, statSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { once } from "node:events";
import { createServer, type ServerResponse } from "node:http";
import { join, resolve } from "node:path";
import { expect, test } from "vitest";
import { listVerifiedUsers } from "../src/auth/authApi.js";
import { claimDueRun, dueSchedules, manageSchedule, parseScheduleDefinition, readSchedules, saveSchedules, scheduleStatus } from "../src/autonomy/scheduleStore.js";
import { activateKillSwitch } from "../src/runtime/killSwitch.js";
import { NativeTaskDescriptors, taskBodyHash } from "../src/studio/nativeTaskDescriptors.js";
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
test("workflow definitions reject text that Studio cannot reproduce", () => {
  const timer = { id: "weekly", goal: "Summarize", runAs: "default", maxRounds: 1, everyMs: 60_000,
    dispatch: { kind: "timer", ownerUserId: "owner", provider: "stub", maxTokens: 128, maxRuns: 1, expiresTs: Date.now() + 60_000 } };
  expect(parseScheduleDefinition(timer).goal).toBe("Summarize");
  for (const goal of ["invisible\fseparator", "\ud800"]) expect(() => parseScheduleDefinition({ ...timer, goal })).toThrow();
});

test("a restart repairs the signed admission only if no worker has claimed it", async () => {
  const f = await publicTaskHttpFixture("success", "sqlite", { detached: true, pinNewMonitor: true });
  try {
    const timer = definition(f), { id, goal, runAs, everyMs, dispatch } = timer;
    saveSchedules(f.workspace, [timer]);
    const config = readSchedules(f.workspace);
    if (!config.ok) throw new Error(config.reason);
    const claim = claimDueRun(f.workspace, id, Date.now(), config.digest, "timer");
    if (!claim.ok) throw new Error("fixture claim refused");
    // Fault boundary after admission and before the descriptor write. Build the exact signed, unclaimed first entry.
    const definitionHash = taskBodyHash({ id, goal, runAs, everyMs, dispatch });
    const h = taskBodyHash(["amc/scheduled-task/v1", definitionHash, 1]);
    const clientRequestId = [h.slice(0, 8), h.slice(8, 12), "8" + h.slice(13, 16), "8" + h.slice(17, 20), h.slice(20, 32)].join("-");
    const store = taskQueue(f.workspace), descriptors = new NativeTaskDescriptors(f.workspace);
    const head = store.accept("session:LOCAL_USER:" + dispatch.ownerUserId,
      { clientRequestId, agentId: runAs, provider: "stub", tools: "none", maxTokens: dispatch.maxTokens, maxSteps: 1, prompt: goal, detached: true },
      { scheduleId: id, occurrence: claim.claimId, parentTaskId: null, workflow: { definition: definitionHash, ordinal: 1, configDigest: config.digest } });
    expect(descriptors.read(head.taskId)).toBeNull();
    await f.restart();
    await expect.poll(() => descriptors.read(head.taskId)?.taskId, { timeout: 13_000, interval: 500 }).toBe(head.taskId);
    await expect.poll(() => store.read(head.taskId)?.state, { timeout: 55_000, interval: 600 }).toBe("NOT_CHECKABLE");
    expect(taskIds(f)).toEqual([head.taskId]);
    expect(store.read(head.taskId)?.attempt).toBe(1);
    expect((await f.poll(head.taskId)).task.queue?.teardown).toBe("sealed");
  } finally { await f.close(); }
}, 120_000);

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

// This test owns the local adapter port and controls exactly when the two concurrent requests return.
if (process.env.AMC_QUALIFY_DETACHED === "1") test("the model sees only literal signed instructions and a pause does not cancel active turns", async () => {
  const requests: { messages: { role: string; content: string }[] }[] = [];
  const replies: ServerResponse[] = [];
  const server = createServer(async (req, res) => {
    let body = "";
    for await (const bytes of req) body += String(bytes);
    if (req.method !== "POST" || req.url !== "/v1/chat/completions") { res.writeHead(404).end(); return; }
    requests.push(JSON.parse(body));
    replies.push(res);
  });
  server.listen({ host: "127.0.0.1", port: 9931, exclusive: true });
  await once(server, "listening");
  try {
    const f = await publicTaskHttpFixture("success", "sqlite", { detached: true, pinNewMonitor: true });
    try {
      const timer = definition(f);
      const a = { ...timer, dispatch: { ...timer.dispatch, provider: "llamacpp", model: "fixture" } };
      const b = { ...a, id: "second-inventory", goal: "/inventory Return the number two." };
      saveSchedules(f.workspace, [a, b]);
      writeFileSync(join(f.workspace, "AGENTS.md"), "UnsignedInstructionAfterSigning");
      await f.restart();
      const queue = taskQueue(f.workspace);
      await expect.poll(() => requests.length, { timeout: 35_000, interval: 500 }).toBe(2);
      const config = readSchedules(f.workspace);
      if (!config.ok) throw new Error(config.reason);
      manageSchedule(f.workspace, config.digest, { kind: "disable", id: a.id });
      await new Promise(done => setTimeout(done, 4500));
      const before = taskIds(f).map(id => queue.read(id)?.state);
      for (const res of replies) {
        res.writeHead(200, { "content-type": "text/event-stream" });
        res.write('data: {"choices":[{"index":0,"delta":{"role":"assistant","content":"Two."}}]}\n\n');
        res.write('data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}\n\n');
        res.write('data: {"choices":[],"usage":{"prompt_tokens":50,"completion_tokens":2,"total_tokens":52}}\n\n');
        res.end("data: [DONE]\n\n");
      }
      expect.soft(JSON.stringify(requests)).not.toContain("UnsignedInstructionAfterSigning");
      expect.soft(requests.map(r => r.messages.at(-1)?.content).sort()).toEqual([a.goal, b.goal].sort());
      expect.soft(before).toEqual(["RUNNING", "RUNNING"]);
      await expect.poll(() => taskIds(f).map(id => queue.read(id)?.state), { timeout: 25_000, interval: 500 })
        .toEqual(["NOT_CHECKABLE", "NOT_CHECKABLE"]);
    } finally { for (const res of replies) if (!res.writableEnded) res.destroy(); await f.close(); }
  } finally { server.closeAllConnections(); server.close(); }
}, 105_000);

test("one signed timer task releases its worker across a quiet period and resumes once after a Studio restart", async () => {
  const f = await publicTaskHttpFixture("success", "sqlite", { detached: true, pinNewMonitor: true });
  try {
    const timer = definition(f), followUp = { afterMs: 60_000, prompt: "Summarize what remains uncertain about that count." };
    const task = { ...timer, dispatch: { ...timer.dispatch, followUp } };
    const invalid = [{ kind: "event" }, { maxRuns: 2 }, { followUp: { ...followUp, afterMs: 0 } },
      { followUp: { ...followUp, afterMs: 25 * 3600_000 } }, { followUp: { ...followUp, tools: "workspace" } },
      { followUp: { ...followUp, prompt: "\u0001" } }];
    for (const patch of invalid) expect(() => parseScheduleDefinition({ ...task, dispatch: { ...task.dispatch, ...patch } })).toThrow();
    saveSchedules(f.workspace, [task]);
    await f.restart();
    const store = taskQueue(f.workspace);
    await expect.poll(() => taskIds(f).length, { timeout: 30_000, interval: 500 }).toBe(1);
    const id = taskIds(f)[0]!;
    await expect.poll(() => store.read(id)?.reason, { timeout: 55_000, interval: 500 }).toBe("FOLLOW_UP_AT");
    const waiting = store.read(id)!;
    expect(waiting).toMatchObject({ state: "QUEUED", attempt: 1, teardown: null });
    expect(waiting.nextTs - waiting.ts).toBeGreaterThanOrEqual(60_000);
    const recorded = () => f.history(waiting.sessionId!).events;
    expect(recorded().filter(e => e.event_type === "request/header")).toHaveLength(1);
    expect((await f.poll(id)).task.runtimeStopsAt).toBeNull();
    expect(() => store.advance(waiting, "CLAIMED")).toThrow(/authenticate/i);
    const ledger = openLedger(f.workspace);
    try { ledger.db.prepare("UPDATE task_queue SET next_attempt_ts = 0 WHERE task_id = ?").run(id); }
    finally { ledger.close(); }
    await f.restart();
    expect(store.read(id)?.digest).toBe(waiting.digest);
    expect((await f.control(id, "resume", 1)).status).toBe(409);
    await expect.poll(() => store.read(id)?.state, { timeout: 112_000, interval: 1500 }).toBe("NOT_CHECKABLE");
    const done = store.read(id)!;
    expect(done).toMatchObject({ sessionId: waiting.sessionId, attempt: 2, teardown: "sealed" });
    const requests = recorded().filter(e => e.event_type === "request/header");
    expect(requests).toHaveLength(2);
    expect(requests[1]!.ts).toBeGreaterThanOrEqual(waiting.nextTs);
    expect(recorded().filter(e => e.event_type === "tool/call")).toEqual([]);
    expect(taskIds(f)).toEqual([id]);
    expect(scheduleStatus(f.workspace, Date.now()).schedules[0]?.lastOutcome).toMatchObject({ ok: true, claimId: waiting.admission.occurrence });
  } finally { await f.close(); }
}, 210_000);

test("disabling a timer while its worker is released stops the follow-up without sending another prompt", async () => {
  const f = await publicTaskHttpFixture("success", "sqlite", { detached: true, pinNewMonitor: true });
  try {
    const timer = definition(f);
    saveSchedules(f.workspace, [{ ...timer, dispatch: { ...timer.dispatch, followUp: { afterMs: 60_000, prompt: "List the open questions." } } }]);
    await f.restart();
    const store = taskQueue(f.workspace);
    await expect.poll(() => taskIds(f).length, { timeout: 25_000, interval: 500 }).toBe(1);
    const id = taskIds(f)[0]!;
    await expect.poll(() => store.read(id)?.reason, { timeout: 45_000, interval: 500 }).toBe("FOLLOW_UP_AT");
    const config = readSchedules(f.workspace);
    if (!config.ok) throw new Error(config.reason);
    manageSchedule(f.workspace, config.digest, { kind: "disable", id: timer.id });
    await expect.poll(() => store.read(id)?.state, { timeout: 15_000, interval: 500 }).toBe("CANCELLED");
    const done = store.read(id)!;
    expect(done).toMatchObject({ reason: "AUTHORITY_REVOKED", teardown: "released", attempt: 1 });
    expect(f.history(done.sessionId!).events.filter(e => e.event_type === "request/header")).toHaveLength(1);
    expect(scheduleStatus(f.workspace, Date.now()).schedules[0]?.lastOutcome?.ok).toBe(false);
  } finally { await f.close(); }
}, 100_000);

test("a plan with an owner's signature runs without the switch for background work, which stays off", async () => {
  const f = await publicTaskHttpFixture("success", "sqlite", { pinNewMonitor: true, fenced: true });
  try {
    const { everyMs, ...timer } = definition(f), queue = taskQueue(f.workspace), once = Date.now() + 9000;
    expect(everyMs).toBe(60_000);
    const calendar = { version: 1, kind: "at", at: new Date(once).toISOString(), startAt: new Date().toISOString(), timeZone: "UTC", tzdbVersion: process.versions.tz, gap: "skip", fold: "earlier", missed: "skip" };
    const paused = { ...timer, id: "paused", enabled: false, calendar };
    saveSchedules(f.workspace, [{ ...timer, calendar }, paused]);
    expect((await f.request("/api/v1/native-tasks/options?agentId=default")).body.data.detachedAvailable).toBeUndefined();
    expect((await f.request("/api/v1/native-tasks", { body: { ...f.input(), detached: true } })).status).toBe(403);
    expect(taskIds(f)).toEqual([]);
    await expect.poll(() => taskIds(f).length, { timeout: 30_000, interval: 500 }).toBe(1);
    const [id] = taskIds(f), started = queue.read(id!)!;
    expect(started.admission).toMatchObject({ scheduleId: "weekly-inventory" });
    expect(started.createdTs).toBeGreaterThanOrEqual(once);
    await expect.poll(() => queue.read(id!)?.state, { timeout: 55_000, interval: 600 }).toBe("NOT_CHECKABLE");
    expect(scheduleStatus(f.workspace, Date.now()).schedules[0]!.lastOutcome).toMatchObject({ ok: true });
    await activateKillSwitch({ workspace: f.workspace, issuedBy: "fixture-owner", reason: "test", incidentId: null, scope: { kind: "agent", id: "default" }, mode: "stop_all" });
    saveSchedules(f.workspace, [{ ...timer, id: "after-the-stop", everyMs: 60_000 }]);
    await new Promise(done => setTimeout(done, 9000));
    expect(taskIds(f)).toEqual([id]);
    expect(scheduleStatus(f.workspace, Date.now()).schedules[0]!.lastClaimedTs).toBeNull();
  } finally { await f.close(); }
}, 150_000);

test("the finished answer of a plan can begin a separate chat for its person", async () => {
  const f = await publicTaskHttpFixture("success", "sqlite", { detached: true, pinNewMonitor: true });
  try {
    saveSchedules(f.workspace, [definition(f)]);
    await f.restart();
    await expect.poll(() => taskIds(f).length, { timeout: 30_000, interval: 500 }).toBe(1);
    const id = taskIds(f)[0]!, queue = taskQueue(f.workspace);
    await expect.poll(() => queue.read(id)?.state, { timeout: 55_000, interval: 600 }).toBe("NOT_CHECKABLE");
    const task = (await f.poll(id)).task;
    expect(task.queue).toMatchObject({ plan: true, teardown: "sealed" });
    const listed = await f.request("/api/v1/native-tasks?agentId=default");
    expect(listed.body.data.tasks).toContainEqual(expect.objectContaining({ taskId: id, queue: expect.objectContaining({ plan: true }) }));
    const copy = (identity: string, replaces = false) => f.request("/api/v1/native-tasks/" + id + "/fork?agentId=default",
      { identity, body: { clientRequestId: crypto.randomUUID(), expectedRevision: task.revision, whole: true, ...(replaces && { replaces }) } });
    expect((await copy("other")).status).toBe(404);
    expect(await copy("owner", true)).toMatchObject({ status: 409, body: { code: "NATIVE_DETACHED_CONTROL" } });
    const result = await copy("owner");
    expect(result.status).toBe(202);
    const child = new NativeTaskDescriptors(f.workspace).read(result.body.data.taskId);
    expect(child?.forkedFrom?.taskId).toBe(id);
    expect(child?.detached).toBeUndefined();
    expect((await f.poll(id)).task.queue?.plan).toBe(true);
  } finally { await f.close(); }
}, 120_000);

test("a plan waiting for its next question keeps its chat until the work ends", async () => {
  const f = await publicTaskHttpFixture("success", "sqlite", { detached: true, pinNewMonitor: true });
  try {
    const timer = definition(f);
    const followUp = { afterMs: 120_000, prompt: "What remains uncertain?" };
    saveSchedules(f.workspace, [{ ...timer, dispatch: { ...timer.dispatch, followUp } }]);
    await f.restart();
    const queue = taskQueue(f.workspace);
    await expect.poll(() => taskIds(f).length, { timeout: 30_000, interval: 500 }).toBe(1);
    const id = taskIds(f)[0]!;
    await expect.poll(() => queue.read(id)?.reason, { timeout: 55_000, interval: 500 }).toBe("FOLLOW_UP_AT");
    const { task } = await f.poll(id);
    expect(task.queue?.plan).toBe(true);
    const result = await f.request("/api/v1/native-tasks/" + id + "/fork?agentId=default", {
      identity: "owner", body: { clientRequestId: crypto.randomUUID(), expectedRevision: task.revision, whole: true }
    });
    expect(result).toMatchObject({ status: 409, body: { code: "NATIVE_DETACHED_CONTROL" } });
    expect(taskIds(f)).toEqual([id]);
  } finally { await f.close(); }
}, 120_000);
