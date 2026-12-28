import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import type { NativeTaskPoll, NativeTaskView } from "../src/studio/nativeTaskTypes.js";
import { clearAgentMarkersForTest } from "./helpers/agentMarkers.js";
import { heardBy } from "./helpers/aiCompanies.js";
import { lmStudioStandIn, type ModelRequest } from "./helpers/lmStudioStandIn.js";
import { publicTaskHttpFixture, type PublicTaskFixture } from "./helpers/publicTaskHttpFixture.js";

/** A chat goes on with another AI: the built Studio, each chat's own process, and a model server on this machine as the other AI. */
let f: PublicTaskFixture, model: Awaited<ReturnType<typeof lmStudioStandIn>>;
beforeAll(async () => { clearAgentMarkersForTest(); model = await lmStudioStandIn(); f = await publicTaskHttpFixture("success", "sqlite", { pinNewMonitor: true }); }, 420_000);
afterAll(async () => { try { await f?.close(); } finally { model?.close(); } }, 60_000);

const lmStudio = { provider: "lmstudio", model: "fixture" };
/** What the model was sent, in the same form as `shown`. */
const heard = (request: ModelRequest): string[] => heardBy(JSON.stringify(request.body)).map(({ role, text }) => `${role}: ${text}`);
const fork = (id: string, expectedRevision: number, more: object = {}, identity = "owner") =>
  f.request(f.taskPath(id, "fork"), { identity, body: { clientRequestId: randomUUID(), expectedRevision, ...more } });
const task = async (id: string): Promise<NativeTaskView> => (await f.poll(id)).task;
const listOf = async (includeArchived: "true" | "false"): Promise<NativeTaskView[]> => (await f.request(`/api/v1/native-tasks?includeArchived=${includeArchived}`)).body.data.tasks as NativeTaskView[];
const count = async (): Promise<number> => (await listOf("true")).length;
/** The numbers of the messages, as the page finds them in both ways to read a chat. */
async function numbers(id: string): Promise<(number | undefined)[]> {
  const [all, page] = [await f.poll(id), (await f.request(`${f.taskPath(id)}&limit=256`)).body.data as NativeTaskPoll]
    .map(({ events }) => events.filter(event => event.kind === "user").map(event => event.message));
  expect(page).toEqual(all);
  return all!;
}
/** What the page shows of a chat. */
const shown = async (id: string): Promise<string[]> => (await f.poll(id)).events.map(event => `${event.kind}: ${event.text}`);

/** Who wrote each answer, and when, in both ways to read a chat. */
async function writers(id: string): Promise<{ provider?: string; model?: string; at?: number }[]> {
  const [all, page] = [await f.poll(id), (await f.request(`${f.taskPath(id)}&limit=256`)).body.data as NativeTaskPoll]
    .map(({ events }) => events.filter(event => event.kind === "assistant").map(({ provider, model, at }) => ({ provider, model, at })));
  expect(page).toEqual(all);
  return all!;
}

async function say(id: string, expectedRevision: number, prompt: string, answer?: string): Promise<ModelRequest | undefined> {
  const asked = answer === undefined ? undefined : model.next();
  const sent = await f.request(f.taskPath(id, "turn"), { body: { clientRequestId: randomUUID(), expectedRevision, prompt } });
  expect(sent.status, JSON.stringify(sent.body)).toBe(202);
  const request = await asked;
  request?.finish(answer);
  expect(await f.settle(id)).toMatchObject({ state: "idle", turnEndReason: "complete" });
  return request;
}
async function chat(...messages: string[]): Promise<string> {
  const made = await f.request("/api/v1/native-tasks", { body: f.input(messages[0]) });
  expect(made.status, JSON.stringify(made.body)).toBe(202);
  const id = made.body.data.taskId as string;
  await f.settle(id);
  for (const [index, message] of messages.slice(1).entries()) await say(id, index + 1, message);
  return id;
}
async function goOn(id: string, expectedRevision: number, more: object): Promise<NativeTaskView> {
  const made = await fork(id, expectedRevision, { words: true, ...more });
  expect(made.status, JSON.stringify(made.body)).toBe(202);
  expect(made.body.data).toMatchObject({ state: "idle", revision: 1, error: null });
  return made.body.data as NativeTaskView;
}

describe("a chat goes on", () => {
  test("with another AI, which reads the conversation so far, and then with the first one again", async () => {
    const old = await chat("How do I water tomatoes?", "And in winter?"), words = await shown(old), first = await writers(old);
    expect(first).toEqual([1, 2].map(() => ({ provider: "stub", model: expect.any(String), at: expect.any(Number) })));
    expect(words.map(line => line.split(":")[0])).toEqual(["user", "assistant", "user", "assistant"]);
    const next = await goOn(old, 2, lmStudio);
    expect(next).toMatchObject({ ...lmStudio, title: "How do I water tomatoes?", tools: "none" });
    expect(await shown(next.taskId)).toEqual(words);
    expect(await writers(next.taskId)).toEqual(first);
    const request = await say(next.taskId, 1, "Go on, please.", "Water less in winter.");
    const both = await writers(next.taskId);
    expect(both).toEqual([...first, { ...lmStudio, at: expect.any(Number) }]);
    expect(heard(request!)).toEqual([...words, "user: Go on, please."]);
    const back = await goOn(next.taskId, 2, { provider: "stub" });
    expect(back).toMatchObject({ provider: "stub", model: null });
    expect((await shown(back.taskId)).slice(-2)).toEqual(["user: Go on, please.", "assistant: Water less in winter."]);
    expect(await writers(back.taskId)).toEqual(both);
    await say(back.taskId, 1, "Thank you.");

    // The record of each new chat names the one before it, and all three check out.
    const opening = (view: NativeTaskView) => (JSON.parse(f.history(view.sessionId!).events[0]!.meta_json) as { parentSession: { sessionId: string } }).parentSession.sessionId;
    expect(opening(next)).toBe((await task(old)).sessionId); expect(opening(back)).toBe(next.sessionId);
    for (const id of [old, next.taskId, back.taskId]) {
      const checked = await f.control(id, "verify", 2);
      expect(checked.body.data, JSON.stringify(checked.body)).toMatchObject({ state: "closed", history: { status: "authenticated" } });
      expect(checked.body.data.verification, checked.body.data.error).toMatch(/^(externally-anchored|anchored-prefix)$/);
    }
  }, 240_000);

  test("from an earlier message, also from one that was copied before", async () => {
    const old = await chat("One.", "Two.", "Three.");
    const second = await goOn(old, 3, { ...lmStudio, upTo: 1 });
    expect((await shown(second.taskId)).filter(line => line.startsWith("user: "))).toEqual(["user: One."]);
    await say(second.taskId, 1, "Another two.", "Fine.");
    expect(await numbers(second.taskId)).toEqual([1, 2]);
    const third = await goOn(second.taskId, 2, { upTo: 2 });
    expect(third).toMatchObject(lmStudio); // the AI of the old chat, when no other one is named
    const request = await say(third.taskId, 1, "Now three.", "Also fine.");
    expect(heard(request!)).toEqual([...(await shown(old)).slice(0, 2), "user: Another two.", "assistant: Fine.", "user: Now three."]);
    expect(await shown((await goOn(third.taskId, 2, { upTo: 0 })).taskId)).toEqual([]);
    const many = await fork(third.taskId, 2, { words: true, upTo: 4 });
    expect(many).toMatchObject({ status: 400, body: { code: "NATIVE_FORK_UP_TO", error: "This chat has 3 messages. Choose a number from 0 to 3." } });
  }, 240_000);

  test("only with an AI that the person may use and has a key for, and a refusal changes nothing", async () => {
    const old = await chat("One."), before = await count(), record = f.history((await task(old)).sessionId!).events.length;
    const refused = async (more: object, status: number, code: string, error: string | RegExp) => {
      const answer = await fork(old, 1, { words: true, ...more });
      expect(answer, JSON.stringify(answer.body)).toMatchObject({ status, body: { code, error: typeof error === "string" ? error : expect.stringMatching(error) } });
    };
    await refused({ provider: "openai", model: "fixture" }, 409, "NATIVE_CREDENTIAL_MISSING", "AMC has no key for this AI company. Add the key, then try again.");
    await refused({ provider: "lmstudio" }, 400, "NATIVE_MODEL_REQUIRED", "Choose a model for this AI, then try again.");
    await refused({ model: "fixture" }, 400, "NATIVE_STUB_MODEL_UNUSED", /has no other models/);
    await refused({ provider: "chatgpt", model: "fixture" }, 409, "NATIVE_CHATGPT_SIGN_IN", "Sign in to ChatGPT again.");
    await refused({ tools: "web" }, 400, "NATIVE_WEB_UNAVAILABLE", "This AI cannot look things up from AMC yet.");
    await refused({ tools: "web", provider: "gemini", model: "fixture" }, 400, "NATIVE_WEB_UNAVAILABLE", /^Gemini can search too\./);
    vi.stubEnv("CLAUDECODE", "1"); // an AI that runs AMC never answers with a person's own sign-in
    try { await refused({ provider: "chatgpt", model: "fixture" }, 403, "NATIVE_PERSON_ONLY", /personal chat/); }
    finally { clearAgentMarkersForTest(); }
    for (const wrong of [{ words: true, provider: "nobody" }, { words: true, upTo: -1 }, { words: true, more: 1 }, { words: false }, { upTo: 0 }, { tools: "none" }, { words: true, tools: "workspace" }, lmStudio, { maxTokens: 64 }])
      expect((await fork(old, 1, wrong)).status, JSON.stringify(wrong)).toBe(400);
    expect((await fork(old, 1, { words: true }, "other")).status).toBe(404);
    expect((await fork(old, 1, { words: true }, "viewer")).status).toBe(403);
    expect(await count()).toBe(before);
    expect(f.history((await task(old)).sessionId!).events).toHaveLength(record);
    await say(old, 1, "Two.");
  }, 180_000);

  test("a chat that works in a folder keeps its folder", async () => {
    const made = await f.request("/api/v1/native-tasks", { body: { ...f.input("Read."), tools: "workspace", toolsDigest: f.operator.toolsDigest } });
    expect(made.status, JSON.stringify(made.body)).toBe(202);
    const id = made.body.data.taskId as string, before = await count();
    await f.settle(id);
    for (const tools of ["web", "none"])
      expect(await fork(id, 1, { words: true, tools })).toMatchObject({ status: 409, body: { code: "NATIVE_FORK_FOLDER", error: "This chat works in a folder. Start a new chat for the web, or for a chat without a folder." } });
    expect(await count()).toBe(before);
  }, 60_000);

  test("after the answer is finished, not in the middle of it", async () => {
    const asked = model.next(), made = await f.request("/api/v1/native-tasks", { body: { ...f.input("One."), ...lmStudio } }), id = made.body.data.taskId as string;
    (await asked).finish("First answer."); await f.settle(id);
    const next = model.next();
    await f.request(f.taskPath(id, "turn"), { body: { clientRequestId: randomUUID(), expectedRevision: 1, prompt: "Two." } });
    const answer = await next;
    const before = await count();
    for (const more of [{ words: true }, { words: true, upTo: 2 }, { whole: true }]) expect(await fork(id, 2, more)).toMatchObject({ status: 409, body: { code: "NATIVE_TURN_BUSY",
      error: "The last answer is not finished yet. Wait for it, or stop it, then try again." } });
    expect(await count()).toBe(before);
    expect(await shown((await goOn(id, 2, { upTo: 1 })).taskId)).toEqual(["user: One.", "assistant: First answer."]);
    answer.finish("Second answer."); await f.settle(id);
    expect((await shown((await goOn(id, 2, {})).taskId)).at(-1)).toBe("assistant: Second answer.");
  }, 180_000);

  test("in place of the old one: try the last message again, or change it", async () => {
    const old = await chat("How do I water tomatoes?", "And in winter?"), before = await shown(old);
    expect((await f.request(f.taskPath(old, "title"), { body: { title: "Garden" } })).status).toBe(200);
    const again = await goOn(old, 2, { upTo: 1, replaces: true });
    expect(again).toMatchObject({ title: "Garden", forkedFrom: old });
    expect(await task(old)).toMatchObject({ state: expect.stringMatching(/^(closed|released)$/), continuedBy: again.taskId, title: "Garden", revision: 2 });
    await say(again.taskId, 1, "And in winter?");
    expect(await shown(again.taskId)).toEqual(before);

    const changed = await goOn(again.taskId, 2, { upTo: 1, replaces: true });
    await say(changed.taskId, 1, "And in spring?");
    expect((await shown(changed.taskId)).filter(line => line.startsWith("user: "))).toEqual(["user: How do I water tomatoes?", "user: And in spring?"]);

    const listed = await listOf("false"), all = await listOf("true"), family = [old, again.taskId, changed.taskId];
    expect(listed.map(item => item.taskId).filter(id => family.includes(id))).toEqual([changed.taskId]);
    expect(family.map(id => all.find(item => item.taskId === id)?.continuedBy)).toEqual([again.taskId, changed.taskId, undefined]);

    // The old chat takes no message and no second successor. Its words can still be copied, and both records check out.
    const goesOn = { status: 409, body: { code: "NATIVE_TASK_CONTINUED", error: "This chat goes on in a new chat, so it takes no more messages. Open the new chat." } };
    expect(await f.request(f.taskPath(old, "turn"), { body: { clientRequestId: randomUUID(), expectedRevision: 2, prompt: "Hello?" } })).toMatchObject(goesOn);
    expect(await fork(old, 2, { words: true, replaces: true })).toMatchObject(goesOn);
    expect(await shown((await goOn(old, 2, {})).taskId)).toEqual(before);
    for (const id of family) {
      if ((await task(id)).state === "released") expect((await f.control(id, "resume", 2)).body.data.state).toBe("idle");
      expect((await f.control(id, "verify", 2)).body.data).toMatchObject({ state: "closed", history: { status: "authenticated" },
        verification: expect.stringMatching(/^(externally-anchored|anchored-prefix)$/) });
    }
  }, 240_000);

  test("a replacement at capacity uses its own place", async () => {
    const others = [await chat("A."), await chat("B."), await chat("C.")], old = await chat("D.");
    const next = await goOn(old, 1, { replaces: true });
    expect(await task(old)).toMatchObject({ state: "released", continuedBy: next.taskId });
    for (const id of [...others, next.taskId]) {
      expect((await task(id)).state).toBe("idle");
      await f.control(id, "release", 1);
    }
  }, 180_000);

  test("both chats stay when a message arrives while the replacement starts", async () => {
    const old = await chat("One.");
    const replacing = fork(old, 1, { words: true, replaces: true });
    await vi.waitFor(async () => {
      expect((await listOf("false")).some(t => t.forkedFrom === old && t.state === "starting")).toBe(true);
    }, { interval: 25, timeout: 20_000 });
    await say(old, 1, "Two.");
    const child = (await replacing).body.data;
    expect(child.error).toBe("The old chat changed in the meantime, so it stays in the list.");
    const ids = (await listOf("false")).map(t => t.taskId);
    expect(ids).toEqual(expect.arrayContaining([old, child.taskId]));
  }, 120_000);

  test("when two windows replace the same chat only one takes its place", async () => {
    const old = await chat("One.");
    const replace = () => fork(old, 1, { words: true, replaces: true });
    const replies = await Promise.all([replace(), replace()]);
    expect(replies.map(r => r.status)).toEqual([202, 202]);
    const winner = (await task(old)).continuedBy;
    expect(replies.map(r => r.body.data.taskId)).toContain(winner);
    expect(replies.find(r => r.body.data.taskId !== winner)?.body.data.error)
      .toBe("The old chat already goes on in another new chat.");
  }, 120_000);

  test("in place of an old one whose process has ended: its record can still be closed", async () => {
    const old = await chat("One."), request = { words: true, replaces: true, clientRequestId: randomUUID(), expectedRevision: 1 };
    expect((await f.control(old, "release", 1)).body.data.state).toBe("released");
    const send = () => f.request(f.taskPath(old, "fork"), { body: request }), first = await send();
    expect(first.body.data, JSON.stringify(first.body)).toMatchObject({ state: "idle", forkedFrom: old });
    expect((await send()).body.data.taskId).toBe(first.body.data.taskId); // the same request makes no second chat
    expect(await task(old)).toMatchObject({ state: "released", continuedBy: first.body.data.taskId, canResume: true });
    expect((await f.control(old, "resume", 1)).body.data.state).toBe("idle");
    expect((await f.control(old, "verify", 1)).body.data).toMatchObject({ state: "closed", verification: expect.stringMatching(/^(externally-anchored|anchored-prefix)$/) });
    const released = await f.control(old, "release", 1);
    expect(released).toMatchObject({ status: 200, body: { data: { state: "closed" } } });
    expect(released.body.data.pausedByPerson).toBeUndefined();
    expect((await task(old)).pausedByPerson).toBeUndefined();
  }, 180_000);
});

test("a release without an intent pauses a chat until a person asks again", async () => {
  const id = await chat("Hello"), expectedRevision = 1;
  const post = (action: string, body: object = {}) => f.request(f.taskPath(id, action), { body: { expectedRevision, ...body } });
  expect(await post("release")).toMatchObject({ status: 200, body: { data: { pausedByPerson: true } } });
  for (const refused of [await post("turn", { prompt: "Again", clientRequestId: randomUUID(), byItself: true }),
    await post("resume", { byItself: true }), await fork(id, 1, { byItself: true }), await fork(id, 1, { words: true, takeOver: true })]) {
    expect(refused).toMatchObject({ status: 409, body: { code: "NATIVE_CHAT_PAUSED" } });
  }
  expect((await task(id)).pausedByPerson).toBe(true);
  expect((await post("resume")).status).toBe(200);
  expect((await task(id)).pausedByPerson).toBeUndefined();
  expect((await post("release", { intent: "rest" })).status).toBe(200);
  expect((await post("turn", { prompt: "Again", byItself: true, clientRequestId: randomUUID() })).status).toBe(202);
  expect((await f.settle(id)).revision).toBe(2);
}, 120000);
test("the view keeps the notice only for a copy that leaves steps in the old chat", async () => {
  const id = await chat("One.");
  const words = await goOn(id, 1, { stepsStay: true });
  expect(words.stepsStayed).toBe(true);
  expect((await task(words.taskId)).stepsStayed).toBe(true);
  const all = await fork(id, 1, { whole: true });
  expect(all.status, JSON.stringify(all.body)).toBe(202);
  const copy = all.body.data as NativeTaskView;
  expect(copy.stepsStayed).toBeUndefined();
  expect((await task(copy.taskId)).stepsStayed).toBeUndefined();
  expect(await shown(copy.taskId)).toEqual(await shown(words.taskId));
}, 180_000);
