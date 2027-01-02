import { expect, test } from "vitest";
import { revokeUser } from "../src/auth/authApi.js";
import { openLedger } from "../src/ledger/ledger.js";
import { activateKillSwitch } from "../src/runtime/killSwitch.js";
import { queueTerminal, taskQueue } from "../src/studio/taskQueueStore.js";
import { publicTaskHttpFixture } from "./helpers/publicTaskHttpFixture.js";

const API = "/api/v1/native-tasks";
test("an owner can stop a background task, and revoking another owner or stopping an agent survives restart", async () => {
  const f = await publicTaskHttpFixture("success", "sqlite", { pinNewMonitor: true, detached: true });
  const queue = taskQueue(f.workspace);
  const start = async (identity: string) => {
    const r = await f.request(API, { identity, body: { ...f.input("Write the word test."), detached: true } });
    expect(r.status, JSON.stringify(r.body)).toBe(202);
    return r.body.data.taskId as string;
  };
  const wait = async (id: string) => {
    await expect.poll(() => {
      const head = queue.read(id);
      return !!head && queueTerminal(head.state);
    }, { interval: 400, timeout: 30_000 }).toBe(true);
    const head = queue.read(id)!;
    expect(head.state, head.reason ?? "No queue reason").toBe("CANCELLED");
  };
  try {
    const options = await f.request(API + "/options?agentId=default");
    expect(options.body.data.detachedAvailable).toBe(true);
    const id = await start("owner");
    expect((await f.control(id, "cancel", 1)).status).toBe(202);
    await wait(id);
    expect((await f.poll(id)).task.completion).toMatchObject({ status: "not-verified" });
    expect(queue.read(id)?.reason).toBe("OWNER_CANCELLED");
    expect(queue.read(id)?.teardown).toBeTruthy();
    const revoked = await start("other");
    // Revoke while the worker is being prepared, before the signed RUNNING transition.
    await expect.poll(() => queue.read(revoked)?.state, { interval: 30, timeout: 15_000 }).toBe("CLAIMED");
    revokeUser({ workspace: f.workspace, username: f.identities.other!.username });
    await wait(revoked);
    expect(queue.read(revoked)?.reason).toBe("AUTHORITY_REVOKED");
    const stopped = await start("owner");
    await expect.poll(() => queue.read(stopped)?.state, { interval: 30, timeout: 15_000 }).toBe("CLAIMED");
    await activateKillSwitch({ workspace: f.workspace, issuedBy: "fixture-owner", reason: "test worker stop", incidentId: null,
      scope: { kind: "agent", id: "default" }, mode: "stop_all" });
    await wait(stopped);
    expect(queue.read(stopped)?.reason).toBe("AUTHORITY_REVOKED");
    await f.restart();
    expect((await f.request(API, { body: { ...f.input(), detached: true } })).status).toBe(403);
    for (const task of [id, revoked, stopped]) {
      const head = queue.read(task);
      expect(head?.state).toBe("CANCELLED");
      if (head?.sessionId) {
        expect(["released", "sealed"]).toContain(head.teardown);
        expect(f.history(head.sessionId).events.some(e => e.event_type === "request/header")).toBe(false);
      } else expect(head?.teardown).toBe("not-started");
    }
  } finally { await f.close(); }
}, 120_000);

test("the queue refuses detected personal data before committing an unredacted admission", async () => {
  const f = await publicTaskHttpFixture("success", "sqlite", { detached: true });
  try {
    const prompt = "Send an invitation to test.person@example.org";
    const r = await f.request(API, { body: { ...f.input(prompt), detached: true } });
    expect(r.status).toBe(403);
    expect(JSON.stringify(r.body)).not.toContain("test.person");
    const ledger = openLedger(f.workspace);
    try {
      expect(ledger.db.prepare("SELECT 1 FROM task_queue").get()).toBeUndefined();
      expect(ledger.getAllEvents().some(e => e.payload_inline?.includes("test.person"))).toBe(false);
    } finally { ledger.close(); }
  } finally { await f.close(); }
}, 90_000);

test("a failed admission can be retried, cancellation works with dispatch disabled, and a lost history isolates one item", async () => {
  const f = await publicTaskHttpFixture("success", "sqlite", { detached: true });
  const queue = taskQueue(f.workspace);
  const list = async () => {
    const reply = await f.request(API + "?agentId=default");
    expect(reply.status, JSON.stringify(reply.body)).toBe(200);
    return reply.body.data.tasks as Array<import("../src/studio/nativeTaskTypes.js").NativeTaskView>;
  };
  try {
    const body = { ...f.input("Pick two fictional fruits."), detached: true };
    const ledger = openLedger(f.workspace);
    try {
      ledger.db.exec("CREATE TRIGGER fixture_refuse BEFORE INSERT ON task_queue BEGIN SELECT RAISE(ABORT,'fixture'); END");
      const refused = await f.request(API, { body });
      expect(refused.status).toBeGreaterThanOrEqual(400);
      ledger.db.exec("DROP TRIGGER fixture_refuse");
      expect(await list()).toHaveLength(0);
    } finally { ledger.close(); }
    const admitted = await f.request(API, { body });
    expect(admitted.status, JSON.stringify(admitted.body)).toBe(202);
    const id = admitted.body.data.taskId;
    const other = await f.request(API, { body: { ...f.input(), detached: true } });
    expect(other.status).toBe(202);
    delete process.env.AMC_DETACHED_TASKS;
    await f.restart();
    expect((await f.request(API + "/options?agentId=default")).body.data.detachedAvailable).toBeFalsy();
    let head = queue.read(id)!;
    if (head.state === "QUEUED") head = queue.advance(head, "CLAIMED");
    if (head.state === "CLAIMED") head = queue.advance(head, "INTERRUPTED");
    expect(head.state).toBe("INTERRUPTED");
    expect((await f.control(id, "cancel", 1)).status).toBe(202);
    await expect.poll(() => queue.read(id)?.state, { interval: 300, timeout: 7000 }).toBe("CANCELLED");
    const ended = queue.read(id); // On a busy computer the work can begin before the restart.
    expect(ended?.teardown).toBe(ended?.sessionId ? "released" : "not-started");
    const stored = openLedger(f.workspace);
    try {
      stored.db.exec("DROP TRIGGER protect_evidence_immutable");
      stored.db.prepare("UPDATE evidence_events SET payload_pruned=1, payload_inline=NULL, payload_pruned_ts=? WHERE id=?")
        .run(Date.now(), head.acceptedId);
    } finally { stored.close(); }
    const tasks = await list();
    expect(tasks.find(t => t.taskId === id)).toMatchObject({ state: "failed", canResume: false, verification: "failed" });
    // The other task stays in the queue. On a busy computer its work can also begin before the restart.
    expect(["QUEUED", "INTERRUPTED"]).toContain(tasks.find(t => t.taskId === other.body.data.taskId)?.queue?.state);
    expect((await f.request(f.taskPath(id))).status).toBe(409);
  } finally { await f.close(); }
}, 90_000);

test("a finished background task outside a plan stays under queue control", async () => {
  const f = await publicTaskHttpFixture("success", "sqlite", { pinNewMonitor: true, detached: true });
  try {
    const start = await f.request(API, { body: { ...f.input("Summarize two fictional orders."), detached: true } });
    expect(start.status).toBe(202);
    const id = start.body.data.taskId as string, queue = taskQueue(f.workspace);
    await expect.poll(() => queueTerminal(queue.read(id)!.state), { interval: 500, timeout: 55_000 }).toBe(true);
    const { task } = await f.poll(id);
    expect(task.queue?.plan).toBeUndefined();
    expect(await f.request(API + "/" + id + "/fork?agentId=default", { body: {
      expectedRevision: task.revision, clientRequestId: crypto.randomUUID(), whole: true
    } })).toMatchObject({ status: 409, body: { code: "NATIVE_DETACHED_CONTROL" } });
  } finally { await f.close(); }
}, 120_000);
