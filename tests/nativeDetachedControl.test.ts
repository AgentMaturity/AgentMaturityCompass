import { expect, test } from "vitest";
import { revokeUser } from "../src/auth/authApi.js";
import { openLedger } from "../src/ledger/ledger.js";
import { activateKillSwitch } from "../src/runtime/killSwitch.js";
import { taskQueue } from "../src/studio/taskQueueStore.js";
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
  const wait = (id: string) => expect.poll(() => queue.read(id)?.state, { interval: 400, timeout: 30_000 }).toBe("CANCELLED");
  try {
    const options = await f.request(API + "/options?agentId=default");
    expect(options.body.data.detachedAvailable).toBe(true);
    const id = await start("owner");
    expect((await f.control(id, "cancel", 1)).status).toBe(202);
    await wait(id);
    expect(queue.read(id)?.reason).toBe("OWNER_CANCELLED");
    expect(queue.read(id)?.teardown).toBeTruthy();
    const revoked = await start("other");
    revokeUser({ workspace: f.workspace, username: f.identities.other!.username });
    await wait(revoked);
    expect(queue.read(revoked)?.reason).toBe("AUTHORITY_REVOKED");
    const stopped = await start("owner");
    await activateKillSwitch({ workspace: f.workspace, issuedBy: "fixture-owner", reason: "test worker stop", incidentId: null,
      scope: { kind: "agent", id: "default" }, mode: "stop_all" });
    await wait(stopped);
    expect(queue.read(stopped)?.reason).toBe("AUTHORITY_REVOKED");
    await f.restart();
    expect((await f.request(API, { body: { ...f.input(), detached: true } })).status).toBe(403);
    for (const task of [id, revoked, stopped]) {
      const head = queue.read(task);
      expect(head?.state).toBe("CANCELLED");
      expect(head?.teardown).toBeTruthy();
      if (head?.sessionId) expect(f.history(head.sessionId).events.some(e => e.event_type === "request/header")).toBe(false);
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
