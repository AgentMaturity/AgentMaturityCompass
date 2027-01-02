import { AMCNativeRefusedError } from "../src/sdk/nativeAgentErrors.js";
import { NativeTaskServiceError } from "../src/studio/nativeTaskTypes.js";
import { whyNot } from "../src/studio/nativeTaskWake.js";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { lmStudioStandIn } from "./helpers/lmStudioStandIn.js";
import { publicTaskHttpFixture, type PublicTaskFixture } from "./helpers/publicTaskHttpFixture.js";

/** A chat goes on without a button: the built Studio, a real sign-in, and each chat's own process with its signed record. */
let f: PublicTaskFixture, model: Awaited<ReturnType<typeof lmStudioStandIn>>;
beforeAll(async () => { model = await lmStudioStandIn(); f = await publicTaskHttpFixture(); }, 420_000);
afterAll(async () => { try { await f?.close(); } finally { model?.close(); } }, 60_000);

const state = async (id: string): Promise<string> => (await f.poll(id)).task.state;
const say = (id: string, expectedRevision: number, prompt = "Go on.") =>
  f.request(f.taskPath(id, "turn"), { body: { clientRequestId: randomUUID(), expectedRevision, prompt } });
async function start(body: object = f.input()): Promise<string> {
  const made = await f.request("/api/v1/native-tasks", { body });
  expect(made.status, JSON.stringify(made.body)).toBe(202);
  return made.body.data.taskId as string;
}
async function chat(): Promise<string> { const id = await start(); await f.settle(id); return id; }

describe("a chat in Studio", () => {
  test("goes on with the next message after a release, a restart of AMC and the end of its process", async () => {
    const id = await chat(), { sessionId } = (await f.poll(id)).task;
    expect((await f.control(id, "release", 1)).body.data.state).toBe("released");
    expect((await say(id, 1, "After the release.")).status).toBe(202);
    expect(await f.settle(id)).toMatchObject({ state: "idle", revision: 2, sessionId });
    await f.restart();
    expect(await state(id)).toBe("released");
    expect((await say(id, 2, "After the restart.")).status).toBe(202);
    expect(await f.settle(id)).toMatchObject({ state: "idle", revision: 3, sessionId });
    const { pid } = JSON.parse(f.history(sessionId!).events.at(-1)!.meta_json).amcSessionWriter;
    process.kill(pid, "SIGKILL"); // the chat's own process, started by this test's Studio
    await vi.waitFor(async () => { expect((await f.poll(id)).task).toMatchObject({ state: "failed",
      error: expect.stringContaining("Your next message starts the program again.") }); }, { timeout: 20_000, interval: 100 });
    expect((await say(id, 3, "After its end.")).status).toBe(202);
    expect(await f.settle(id)).toMatchObject({ state: "idle", revision: 4, sessionId });
    const said = (await f.poll(id)).events.filter(event => event.kind === "user").map(event => event.text);
    expect(said.slice(1)).toEqual(["After the release.", "After the restart.", "After its end."]);
    const closed = await f.control(id, "verify", 4);
    expect(closed.body.data).toMatchObject({ state: "closed" });
    const refused = await say(id, 4);
    expect(refused).toMatchObject({ status: 409, body: { code: "NATIVE_TASK_CLOSED", error: "This chat is closed, so it takes no more messages. Start a new chat to go on." } });
  }, 240_000);

  test("recovers immediately after seeing its writer die in the middle of an answer", async () => {
    const asked = model.next(), id = await start({ ...f.input("Write a long answer."), provider: "lmstudio", model: "fixture" });
    (await asked).finish("First answer.");
    const { sessionId } = await f.settle(id);
    const { pid } = JSON.parse(f.history(sessionId!).events.at(-1)!.meta_json).amcSessionWriter;
    const second = model.next();
    expect((await say(id, 1, "A second answer.")).status).toBe(202);
    (await second).write("Half of the answer.");
    process.kill(pid, "SIGKILL");
    await vi.waitFor(async () => expect(await state(id)).toBe("failed"), { timeout: 20_000, interval: 100 });
    const next = model.next();
    expect((await say(id, 2)).status).toBe(202);
    (await next).finish("Still here.");
    expect(await f.settle(id)).toMatchObject({ state: "idle", revision: 3, sessionId });
    expect(f.history(sessionId!).events.filter(e => e.event_type === "session/recovered")).toHaveLength(1);
    expect((await f.control(id, "release", 3)).body.data.state).toBe("released");
  }, 120_000);

  test("gives way to a new one when it was idle longest, never while it writes or waits for a decision", async () => {
    const writer = async (): Promise<{ id: string; answer: Awaited<ReturnType<typeof model.next>> }> => {
      const asked = model.next(), id = await start({ ...f.input("Write something long."), provider: "lmstudio", model: "fixture" });
      return { id, answer: await asked };
    };
    const writing = [await writer()], first = await chat(), second = await chat();
    expect((await say(first, 1)).status).toBe(202); await f.settle(first); // so the second is idle longer
    writing.push(await writer());
    expect(await Promise.all([first, second].map(state))).toEqual(["idle", "idle"]);
    writing.push(await writer());
    expect(await Promise.all([first, second].map(state))).toEqual(["idle", "released"]);
    const waiting = await start(f.input("Run the check.", true));
    expect(await state(first)).toBe("released");
    await vi.waitFor(async () => { expect((await f.poll(waiting)).task.approvals).toHaveLength(1); }, { timeout: 60_000, interval: 100 });

    const refused = await f.request("/api/v1/native-tasks", { body: f.input() });
    expect(refused).toMatchObject({ status: 429, body: { code: "NATIVE_CAPACITY",
      error: "Four chats are busy, and AMC runs four at a time. Wait until one is finished, or stop one, then try again." } });
    expect((await say(second, 1)).status).toBe(429);
    expect((await f.poll(waiting)).task).toMatchObject({ state: "running", approvals: [{ status: "PENDING" }] });
    for (const { id, answer } of writing) {
      expect(await state(id)).toBe("running");
      answer.finish("Done.");
      expect(await f.settle(id)).toMatchObject({ state: "idle", turnEndReason: "complete" });
    }
    expect((await say(second, 1, "Now there is a place.")).status).toBe(202);
    expect(await f.settle(second)).toMatchObject({ state: "idle", revision: 2 });
    expect(await f.settle(waiting)).toMatchObject({ state: "idle" }); // the two reviewers decide only now
  }, 300_000);

  test("makes the other chat give way where only one can write to the record at a time", async () => {
    const usual = f; f = await publicTaskHttpFixture("success", "jsonl");
    try {
      const first = await chat(), asked = model.next();
      const second = await start({ ...f.input("Keep writing."), provider: "lmstudio", model: "fixture" });
      const answer = await asked;
      for (const result of [await say(first, 1), await f.request("/api/v1/native-tasks", { body: f.input() })])
        expect(result).toMatchObject({ status: 429, body: { code: "NATIVE_CAPACITY" } });
      answer.finish("Done.");
      await f.settle(second);
      expect(await Promise.all([first, second].map(state))).toEqual(["released", "idle"]);
      expect((await say(first, 1)).status).toBe(202);
      expect(await f.settle(first)).toMatchObject({ state: "idle", revision: 2, turnEndReason: "complete" });
      expect(await state(second)).toBe("released");
    } finally { try { await f.close(); } finally { f = usual; } }
  }, 420_000);
});

test.each(["TAMPERED", "ROLLBACK_DETECTED", "FORK_DETECTED"])("a chat that cannot restart after %s names the record check", reason => {
  expect(whyNot(new AMCNativeRefusedError(-32003, "refused", { reason }), f.workspace))
    .toBe("Its record does not check out. In a terminal, amc session check shows what is wrong and what you can do.");
});

test.each(["MISSING", "UNRECOVERED"])("a chat that cannot restart after %s offers a new chat", reason => {
  expect(whyNot(new AMCNativeRefusedError(-32003, "refused", { reason }), f.workspace))
    .toBe("AMC does not find its way through the record of this chat. Start a new chat to go on.");
});

test.each(["SCOPE_CHANGED", "NATIVE_SCOPE_CHANGED"])("a chat that cannot restart after %s explains the new tools", reason => {
  expect(whyNot(new NativeTaskServiceError(reason, 409, "detail"), f.workspace))
    .toBe("The tools that this agent may use have changed since the chat began. Start a new chat to go on.");
});

test.each(["idle", "released"])("only the owner reads background commands while a chat is %s", async how => {
  const { clearAgentMarkersForTest } = await import("./helpers/agentMarkers.js");
  clearAgentMarkersForTest();
  try {
    const id = await chat(), path = f.taskPath(id, "background");
    if (how === "released") expect((await f.control(id, "release", 1)).body.data.state).toBe("released");
    expect((await f.request(path, { identity: "other" })).status).toBe(404);
    expect(await f.request(path)).toMatchObject({ status: 200, body: { data: { commands: [] } } });
  } finally { vi.unstubAllEnvs(); }
}, 60_000);
