/** "Do this every time?": AMC counts presses and never reads a message. It asks once, and the answer is final. */
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";

const regulated = vi.hoisted(() => ({ on: false }));
vi.mock("../../src/leases/regulatedProfile.js", async importOriginal => ({
  ...(await importOriginal<typeof import("../../src/leases/regulatedProfile.js")>()),
  regulatedLeaseProfile: () => ({ regulated: regulated.on, maxLeaseTtlMs: null, verified: true })
}));

import { handleAboutYouRoute } from "../../src/api/aboutYouRouter.js";
import type { NativeTaskApiContext } from "../../src/api/nativeTasksRouter.js";
import { setApiLogSink } from "../../src/api/requestContext.js";
import { initWorkspace } from "../../src/workspace.js";
import { chatNumber, PERSON } from "../helpers/aboutYouChat.js";
import { clearAgentMarkersForTest } from "../helpers/agentMarkers.js";
import { callRoute } from "../helpers/routeCall.js";

const ME = `session:LOCAL_USER:${PERSON}`;
let project = "", home = "";
beforeAll(() => {
  vi.stubEnv("AMC_VAULT_PASSPHRASE", "about-you-asks-fixture");
  project = realpathSync(mkdtempSync(join(tmpdir(), "amc-you-asks-")));
  initWorkspace({ workspacePath: project, agentId: "default", trustBoundaryMode: "isolated" });
});
beforeEach(() => {
  setApiLogSink(() => {});
  clearAgentMarkersForTest();
  vi.stubEnv("AMC_VAULT_PASSPHRASE", "about-you-asks-fixture");
  home = realpathSync(mkdtempSync(join(tmpdir(), "amc-you-home-")));
  vi.stubEnv("AMC_HOME", home);
});
afterEach(() => { regulated.on = false; setApiLogSink(null); vi.unstubAllEnvs(); rmSync(home, { recursive: true, force: true }); });
afterAll(() => rmSync(project, { recursive: true, force: true }));

const file = () => join(home, "state", "about-you", `${PERSON}.json`);
const send = async (method: string, path = "", body?: unknown, who = ME) => {
  const { status, json } = await callRoute((pathname, verb, req, res, workspace) =>
    handleAboutYouRoute(pathname, verb, req, res, { workspace, nativeTasks: { principalId: who } as NativeTaskApiContext }), project, method, `/api/v1/about-you${path}`, body);
  return { status, data: json?.data, code: (json as { code?: string } | undefined)?.code };
};
const claude = (more = {}) => chatNumber(project, null, PERSON, { provider: "anthropic", model: "claude-x", ...more });
const press = async (signal: string, chat: string) => (await send("POST", "/signals", { signal, chat })).data;
/** Press the same button in new chats until AMC asks, and return the question. */
const pressIn = async (chats: number, signal: string) => {
  for (let index = 1; index < chats; index++) expect(await press(signal, claude()), `${signal} ${index}`).toEqual({ ask: null });
  return (await press(signal, claude())).ask;
};
const say = async (id: string, answer: unknown) => send("POST", `/asked/${id}`, answer);

describe("the question", () => {
  test("comes with the second chat, not with the second press", async () => {
    const [first, second] = [claude(), claude()];
    expect(await press("answers.shorter", first)).toEqual({ ask: null });
    expect(await press("answers.shorter", first)).toEqual({ ask: null });
    expect((await send("GET")).data.noticed).toEqual([]); // The page shows only what the person can answer.
    const { ask } = await press("answers.shorter", second);
    expect(ask).toEqual({ id: expect.stringMatching(/^[0-9a-f]{32}$/), kind: "answers", text: "Short answers first.", chats: 2 });

    // Until the person answers, the page shows what AMC counted, and no AI gets it.
    const { lines, noticed } = (await send("GET")).data;
    expect(lines).toEqual([]);
    expect(noticed).toEqual([{ signal: "answers.shorter", count: 3, chats: 2, kind: "answers", text: "Short answers first.", because: "You pressed Shorter in two chats.", ask: ask.id }]);
  });

  test("becomes a line that says where it came from when the person says yes", async () => {
    const ask = await pressIn(2, "answers.shorter");
    const { data } = await say(ask.id, { answer: "yes" });
    expect(data.lines).toEqual([{ id: data.added[0], number: 1, kind: "answers", text: "Short answers first.", on: true, from: "asked",
      because: "You pressed Shorter in two chats and said yes.", assistant: null, checked: null, at: expect.any(String) }]);
    expect(data.noticed).toEqual([]);
    expect(await pressIn(3, "answers.shorter")).toBeNull();
    expect((await send("GET")).data.noticed).toEqual([]);
    // In other words it is the person's own line, and not what the presses said.
    expect((await send("PATCH", `/lines/${data.added[0]}`, { text: "Long answers." })).data.lines).toMatchObject([{ text: "Long answers.", from: "you", because: null }]);
  });

  test("can be answered with the person's own words, which go through the same check as any line", async () => {
    const ask = await pressIn(2, "answers.shorter");
    expect(await say(ask.id, { answer: "yes", text: "Short, and send it to meera@north-clinic.example." })).toMatchObject({ status: 400, code: "IDENTIFIER_FOUND" });
    const { data } = await say(ask.id, { answer: "yes", text: "Short, but with the reason." }); // The question was still open.
    expect(data.lines).toMatchObject([{ text: "Short, but with the reason.", from: "asked" }]);
  });

  test("never comes back after a no, until the person deletes everything", async () => {
    const ask = await pressIn(2, "answers.simpler");
    expect((await say(ask.id, { answer: "no" })).data).toMatchObject({ lines: [], noticed: [], added: [] });
    expect(await pressIn(4, "answers.simpler")).toBeNull();
    await send("DELETE", "", { confirmed: true });
    expect(await pressIn(2, "answers.simpler")).toMatchObject({ text: "Simple words, no expert words." });
  });

  test("waits on the page when nobody answers it, and does not come back in a later chat", async () => {
    const ask = await pressIn(2, "answers.shorter");
    expect(await pressIn(4, "answers.shorter")).toBeNull();
    expect((await send("GET")).data.noticed).toMatchObject([{ signal: "answers.shorter", chats: 2, because: "You pressed Shorter in two chats.", ask: ask.id }]);
    expect((await say(ask.id, { answer: "yes" })).data.lines).toMatchObject([{ text: "Short answers first." }]);
  });

  test("is asked once in a chat, whatever else the person presses there", async () => {
    const [first, second, third] = [claude(), claude(), claude()];
    await press("answers.shorter", first); await press("answers.simpler", first);
    expect((await press("answers.shorter", second)).ask).not.toBeNull();
    expect(await press("answers.simpler", second)).toEqual({ ask: null });
    expect(await press("answers.shorter", second)).toEqual({ ask: null });
    expect((await press("answers.simpler", third)).ask).toMatchObject({ chats: 3 });
  });

  test("counts a chat that goes on as a new record as the same chat", async () => {
    const first = claude();
    const second = claude({ forkedFrom: { taskId: first, sessionId: "one" } });
    const third = claude({ forkedFrom: { taskId: second, sessionId: "two" } });
    for (const chat of [first, second, third]) expect(await press("answers.steps", chat)).toEqual({ ask: null });
    expect((await press("answers.steps", claude())).ask).toMatchObject({ text: "Steps when I ask how to do something.", chats: 2 });
  });

  test("does not come when a line already says it", async () => {
    await send("POST", "/lines", { kind: "answers", text: "Short answers first." });
    expect(await pressIn(3, "answers.shorter")).toBeNull();
    expect((await send("GET")).data.noticed).toEqual([]);
  });

  test("knows languages by their names, and a table", async () => {
    expect(await pressIn(2, "language.de")).toMatchObject({ kind: "language", text: "Answer in German." });
    expect(await pressIn(2, "language.pt")).toMatchObject({ text: "Answer in Portuguese." });
    expect(await pressIn(2, "answers.table")).toMatchObject({ kind: "answers", text: "A table when there are several things to compare." });
    expect((await send("GET")).data.noticed.map((one: { because: string }) => one.because).sort())
      .toEqual(["You asked for German in two chats.", "You asked for Portuguese in two chats.", "You asked for a table in two chats."]);
  });
});

describe("which AI for what", () => {
  test("is asked with the third chat, and a yes also makes it the first choice for that work", async () => {
    const ask = await pressIn(3, "work.write.anthropic");
    expect(ask).toMatchObject({ kind: "tools", text: "For texts, ask Claude first.", chats: 3 });
    const { data } = await say(ask.id, { answer: "yes" });
    expect(data.lines).toMatchObject([{ kind: "tools", text: "For texts, ask Claude first.", because: "You took Claude's answer in three chats and said yes." }]);
    expect(data.work).toEqual({ write: { provider: "anthropic", model: "claude-x" } });

    // The line and the choice are one thing for the person: off is off, and gone is gone.
    const line = `/lines/${data.added[0]}`;
    expect((await send("PATCH", line, { on: false })).data.work).toEqual({});
    expect((await send("PATCH", line, { on: true })).data.work).toEqual(data.work);
    expect((await send("DELETE", line)).data).toMatchObject({ lines: [], work: {} });
  });

  test("a no and a yes count for the AI, whichever of its two names in AMC answered", async () => {
    const openai = { provider: "openai", model: "gpt-x" } as const, second = { provider: "openai-responses", model: "gpt-y" } as const;
    const asks = async (work: string, ...ais: (typeof openai | typeof second)[]) => {
      const answers = [];
      for (const ai of ais) answers.push((await press(`work.${work}.${ai.provider}`, claude(ai))).ask);
      return answers;
    };
    const [, , no] = await asks("write", openai, openai, openai);
    expect(no).toMatchObject({ text: "For texts, ask OpenAI first." });
    await say(no.id, { answer: "no" });
    expect(await asks("write", second, second, second, second)).toEqual([null, null, null, null]);

    // Both names count together, and the choice keeps the one that answered last.
    const [first, next, yes] = await asks("code", openai, openai, second);
    expect([first, next, yes]).toMatchObject([null, null, { text: "For code, ask OpenAI first.", chats: 3 }]);
    expect((await say(yes.id, { answer: "yes" })).data.work).toEqual({ code: second });
    expect((await send("PATCH", "", { work: { code: openai } })).data).toMatchObject({ work: { code: openai }, lines: [{ text: "For code, ask OpenAI first." }] });
    // OpenAI is already the first one for tables, so there is nothing to ask.
    await send("PATCH", "", { work: { data: second } });
    expect(await asks("data", openai, openai, openai)).toEqual([null, null, null]);
  });

  test("changes nothing but the line when the person says it in other words, then or later", async () => {
    const first = await pressIn(3, "work.code.anthropic");
    expect((await say(first.id, { answer: "yes", text: "For code, ask the one that explains more." })).data.work).toEqual({});
    const { data } = await say((await pressIn(3, "work.plan.anthropic")).id, { answer: "yes" });
    expect(data.work).toHaveProperty("plan");
    expect((await send("PATCH", `/lines/${data.added[0]}`, { text: "For plans, ask two of them." })).data.work).toEqual({});
  });

  test("never says one AI while another one is chosen", async () => {
    const yes = async (signal: string, more = {}) => {
      for (const last of [false, false, true]) { const { ask } = await press(signal, claude(more)); if (last) return (await say(ask.id, { answer: "yes" })).data; }
    };
    const grok = { provider: "xai", model: "grok-x" } as const, words = (data: { lines: { text: string }[] }) => data.lines.map(line => line.text);
    await yes("work.write.anthropic");
    // A later yes to another AI takes the place of the first line.
    const second = await yes("work.write.xai", grok);
    expect([words(second), second.work]).toEqual([["For texts, ask Grok first."], { write: grok }]);
    // Another model of the same AI: the line is still true. Another AI: it is not.
    const newer = { ...grok, model: "grok-y" }, own = { provider: "anthropic", model: "claude-y" };
    const same = (await send("PATCH", "", { work: { write: newer } })).data;
    expect([words(same), same.work]).toEqual([["For texts, ask Grok first."], { write: newer }]);
    // With the line switched off, the choice the person makes on the page counts by itself.
    await send("PATCH", `/lines/${same.lines[0].id}`, { on: false });
    expect((await send("PATCH", "", { work: { write: grok } })).data).toMatchObject({ lines: [{ on: false }], work: { write: grok } });
    const other = (await send("PATCH", "", { work: { write: { ...own, provider: "openai" }, code: own } })).data;
    expect([words(other), other.work]).toEqual([["For texts, ask Grok first."], { write: { ...own, provider: "openai" }, code: own }]);
    // Claude is already the first one for code, so there is nothing to ask.
    expect(await pressIn(4, "work.code.anthropic")).toBeNull();
  });

  test("believes only an answer that this AI gave", async () => {
    expect(await send("POST", "/signals", { signal: "work.write.openai", chat: claude() })).toMatchObject({ status: 400, code: "INPUT_INVALID" });
    expect(await press("work.write.stub", chatNumber(project, null))).toEqual({ ask: null }); // The stand-in AI has no model to choose.
    expect(existsSync(file())).toBe(false);
  });
});

describe("AMC does not count", () => {
  test("a button it does not know", async () => {
    for (const signal of ["", "answers.longer", "answers.shorter.x", "answers.constructor", "language.xx", "language.de-de", "language.en-zz", "language.toString", "language", "work.cooking.anthropic", "work.write.nobody", "work.write", "Answers.shorter"]) {
      expect(await send("POST", "/signals", { signal, chat: claude() }), signal).toMatchObject({ status: 400, code: "INPUT_INVALID" });
    }
    expect(await send("POST", "/signals", { signal: "answers.shorter", chat: claude(), words: "please" })).toMatchObject({ status: 400 });
    expect(existsSync(file())).toBe(false);
  });

  test("a chat of somebody else, or one that is not there", async () => {
    for (const chat of [chatNumber(project, null, "9b2f4c1e-0a55-4d0e-8a77-2f6f6f0f9a10"), "a".repeat(64), "../x"]) {
      expect(await send("POST", "/signals", { signal: "answers.shorter", chat })).toMatchObject({ status: 404, code: "CHAT_NOT_FOUND" });
    }
    expect(existsSync(file())).toBe(false);
  });

  test("while the person paused it, where it is not allowed, with a damaged file, and for nobody", async () => {
    await send("PATCH", "", { on: false });
    expect(await pressIn(3, "answers.shorter")).toBeNull();
    await send("PATCH", "", { on: true });
    regulated.on = true;
    expect(await pressIn(3, "answers.shorter")).toBeNull();
    regulated.on = false;
    expect((await send("GET")).data.noticed).toEqual([]);
    writeFileSync(file(), "not json");
    expect(await pressIn(3, "answers.shorter")).toBeNull();
    expect(readFileSync(file(), "utf8")).toBe("not json");
    for (const who of ["bootstrap-admin", "session:LOCAL_USER:local-demo"]) {
      expect((await send("POST", "/signals", { signal: "answers.shorter", chat: claude() }, who)).data).toEqual({ ask: null });
    }
  });
});

test("an answer to no question, a second answer and half an answer are refused", async () => {
  const ask = await pressIn(2, "answers.shorter");
  expect(await say("0".repeat(32), { answer: "yes" })).toMatchObject({ status: 404, code: "ASK_NOT_FOUND" });
  for (const wrong of [{}, { answer: "maybe" }, { answer: "no", text: "Long answers." }, { answer: "yes", text: 7 }]) {
    expect(await say(ask.id, wrong)).toMatchObject({ status: 400, code: "INPUT_INVALID" });
  }
  regulated.on = true;
  expect(await say(ask.id, { answer: "yes" })).toMatchObject({ status: 403, code: "NOT_ALLOWED" });
  regulated.on = false;
  await say(ask.id, { answer: "yes" });
  expect(await say(ask.id, { answer: "no" })).toMatchObject({ status: 409, code: "ASK_ANSWERED" });
  expect((await send("GET")).data.lines).toHaveLength(1);
});
