import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { acts } from "../../../src/console/assets/chat/answers.js";
import { ask } from "../../../src/console/assets/chat/ask.js";
import { everyChatActs, look } from "../../../src/console/assets/chat/always.js";
import { now, openChat } from "../../../src/console/assets/chat/flow.js";
import { neededActs } from "../../../src/console/assets/chat/needed.js";
import { act, options } from "../../../src/console/assets/chat/server.js";
import { apiNativeRequest } from "../../../src/console/assets/api.js";
import { readApi } from "../../../src/console/assets/hpKit.js";

import * as network from "../../../src/console/assets/api.js";
import * as reads from "../../../src/console/assets/hpKit.js";
import * as messages from "../../../src/console/assets/chat/ask.js";
import * as bar from "../../../src/console/assets/chat/bar.js";
import * as flow from "../../../src/console/assets/chat/flow.js";
import * as marks from "../../../src/console/assets/chat/marks.js";
import * as server from "../../../src/console/assets/chat/server.js";

const requestId = "f1562bac-6bc4-4da3-b153-52ed973a620f";

// Keep the real page modules linked to each other before replacing their I/O.
beforeEach(() => {
  vi.spyOn(network, "apiNativeRequest").mockResolvedValue({});
  vi.spyOn(reads, "readApi").mockResolvedValue({});
  vi.spyOn(messages, "ask").mockResolvedValue(true);
  vi.spyOn(messages, "newNumber").mockReturnValue(requestId);
  vi.spyOn(bar, "draft").mockReturnValue("");
  vi.spyOn(bar, "field").mockReturnValue(null);
  vi.spyOn(bar, "keepDraft").mockImplementation(() => {});
  vi.spyOn(flow, "now").mockReturnValue({ turns: [] } as never);
  vi.spyOn(flow, "openChat").mockResolvedValue(undefined);
  vi.spyOn(flow, "refresh").mockResolvedValue(undefined);
  vi.spyOn(marks, "pinAlong").mockResolvedValue(undefined);
  vi.spyOn(server, "act").mockResolvedValue({});
  vi.spyOn(server, "options").mockResolvedValue({});
  vi.spyOn(server, "chats").mockResolvedValue([]);
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

function page() {
  vi.stubGlobal("document", { getElementById: () => null });
  const task = { taskId: "first", revision: 1, state: "idle", handed: { kind: "question", questions: [{ command: "pwd" }] } };
  const state = { open: task.taskId, chats: [task], chat: { task } };
  const set = (patch: object) => Object.assign(state, patch);
  return { state, set, draw: vi.fn(set), me: { userId: "reader" } as { userId: string; roles?: string[] }, show: vi.fn(), shut: vi.fn(), toast: vi.fn() };
}

test.each(["chat", "person", "closed"])("the Git name stays with the person and chat that asked for it (%s)", async change => {
  const api = page();
  vi.mocked(readApi).mockResolvedValue({ name: "Robin <robin@example.org>" });
  const waiting = neededActs["commit-name"]("", {}, api);
  if (change === "person") api.me = { userId: "next" };
  else if (change === "closed") api.state.chat.task.state = "closed";
  else api.set({ open: "second", chat: { task: { taskId: "second" } } });
  await waiting;
  expect(api.show).not.toHaveBeenCalled();
});

test("only the current chat shows the rule preview", async () => {
  const api = page();
  vi.mocked(apiNativeRequest).mockResolvedValue({ words: [], weaker: [], also: [] });
  const waiting = look({ commands: true }, "Read this", api);
  api.set({ open: "second", chat: null });
  await waiting;
  expect(api.show).not.toHaveBeenCalled();
});

test("a signed rule resumes only the chat that requested it", async () => {
  vi.stubGlobal("FormData", class { getAll() { return []; } });
  const api = page(), then = vi.fn();
  vi.mocked(apiNativeRequest).mockResolvedValue({ words: [], weaker: [], also: [] });
  await look({ commands: true }, "Read this", api, { then });
  expect(api.show).toHaveBeenCalledOnce();
  vi.mocked(options).mockImplementation(async () => { api.set({ open: "second", chat: null }); return {}; });
  await everyChatActs.sign("", {}, api);
  expect(then).not.toHaveBeenCalled();
});

test.each(["second", "copy"])("a command continuation goes only to the opened copy (%s)", async id => {
  const api = page();
  vi.mocked(act).mockResolvedValue({ taskId: "copy", state: "idle" });
  vi.mocked(openChat).mockImplementation(async () => { api.set({ open: id, chat: { task: { taskId: id, state: "idle" } } }); });
  await neededActs["needed-go"]("", {}, api);
  expect(openChat).toHaveBeenCalledWith(api, "copy", "replaceState", false, true);
  expect(ask).toHaveBeenCalledTimes(id === "copy" ? 1 : 0);
});

test.each(["closed", "unconfirmed"])("only a current question offers a command (%s)", async status => {
  const { neededPaper } = await import("../../../src/console/assets/chat/needed.js");
  const { task } = page().state.chat;
  if (status === "closed") task.state = status;
  else Object.assign(task.handed, { unconfirmed: true });
  expect(String(neededPaper({ task, me: { roles: ["OWNER"] } }))).not.toContain("needed-open");
});

test.each(["chat", "person"])("a delayed copy refusal stays with its original %s", async change => {
  const api = { ...page(), ask: vi.fn() };
  vi.mocked(act).mockRejectedValue({ code: "NATIVE_COPY_REFUSED", message: "The first chat stays here." });
  const waiting = neededActs["needed-go"]("", {}, api);
  if (change === "person") api.me = { userId: "other" };
  else api.set({ open: "second", chat: null });
  await waiting;
  expect(api.ask).not.toHaveBeenCalled();
});

test("the first automatic message keeps the way back to the steps of the old chat", async () => {
  const api = page();
  vi.mocked(now).mockReturnValueOnce({ turns: [{ steps: [{ text: "read" }], pictures: [] }] } as never);
  vi.mocked(act).mockResolvedValue({ taskId: "copy", state: "idle" });
  vi.mocked(openChat).mockImplementation(async () => { api.set({ open: "copy", chat: { task: { taskId: "copy", state: "idle" } } }); });
  vi.mocked(ask).mockImplementation(async () => { api.set({ next: null }); return true; });
  await neededActs["needed-go"]("", {}, api);
  expect(act).toHaveBeenCalledWith(expect.anything(), "fork", expect.objectContaining({ whole: true, newTools: true, replaces: true, asked: true }));
  expect(ask).toHaveBeenCalledWith(api, "Go on: you can run commands now.");
  const line = String((api.state as { next?: unknown }).next);
  expect(line).toContain("The steps stayed in the old chat.");
  expect(line).toContain("Open the old chat");
  expect(line).toContain("first");
});

test.each([false, true])("go on from a finished chat with steps when archived is %s", async archived => {
  const api = page(), task = { ...api.state.chat.task, state: "closed", sessionId: "signed", archived, history: { status: "authenticated" } };
  api.set({ chat: { task } });
  const view = { task, turns: [{ steps: [{ text: "read" }], pictures: [] }] };
  vi.mocked(now).mockReturnValueOnce(view as never);
  if (!archived) vi.mocked(now).mockReturnValueOnce(view as never);
  vi.mocked(act).mockResolvedValue({ taskId: "copy", state: "idle" });
  vi.mocked(openChat).mockImplementation(async () => { api.set({ open: "copy", chat: { task: { taskId: "copy", state: "idle" } } }); });
  await acts["go-on-new"]("", {}, api);
  expect(act).toHaveBeenCalledWith(task, "fork", archived ? { clientRequestId: requestId, words: true, upTo: undefined, stepsStay: true }
    : { clientRequestId: requestId, whole: true });
  expect(String((api.state as { next?: unknown }).next)).toContain("Open the old chat");
});

test("the message about a signed site waits until AMC has read the chat again", async () => {
  vi.stubGlobal("FormData", class { getAll() { return []; } });
  let release!: () => void;
  const api = page(), read = new Promise<void>(resolve => { release = resolve; });
  vi.mocked(apiNativeRequest).mockResolvedValue({ words: [], weaker: [], also: [] });
  vi.mocked(options).mockResolvedValue({});
  vi.mocked(openChat).mockImplementation(() => read);
  api.me = { ...api.me, roles: ["OWNER"] };
  api.set({ reachChoice: { current: () => true, wanted: ["docs.example.org"] } });
  await neededActs["reach-site"]("docs.example.org", {}, api);
  const signing = everyChatActs.sign("", {}, api);
  await vi.waitFor(() => expect(openChat).toHaveBeenCalledWith(api, "first", "replaceState"));
  expect(ask).not.toHaveBeenCalled();
  release();
  await signing;
  expect(ask).toHaveBeenCalledExactlyOnceWith(api, "Go on: commands can reach it now.");
});

test.each([true, false])("copying a full chat reads the latest rules when they changed (%s)", async changed => {
  const { chats } = await import("../../../src/console/assets/chat/server.js");
  const { wholeActs } = await import("../../../src/console/assets/chat/whole.js");
  const api = page(), task = { taskId: "full", revision: 7, title: "Notes", tools: "workspace", toolsDigest: "before" };
  api.set({ can: { scope: { ready: true, digest: changed ? "now" : "before" } } });
  vi.mocked(chats).mockResolvedValue([task]);
  vi.mocked(act).mockResolvedValue({ taskId: "copy", state: "idle" });
  await wholeActs["copy-full"]("full", {}, api);
  expect(act).toHaveBeenCalledExactlyOnceWith(task, "fork", { clientRequestId: requestId, whole: true, replaces: true, ...(changed && { newTools: true }) });
  expect(openChat).toHaveBeenCalledWith(api, "copy", "pushState", false, false);
});

test.each([{ busy: true }, { readOnly: true }, { task: { state: "closed" } }])("Draw it waits for a writable chat (%s)", change => {
  const api = page();
  vi.mocked(now).mockReturnValue({ task: api.state.chat.task, ...change });
  acts["draw-it"]("", {}, api);
  expect(api.toast).toHaveBeenCalledWith(expect.stringMatching(/still writing|only read/));
  expect(ask).not.toHaveBeenCalled();
});

test("Draw it identifies a long diagram by its first eighty characters", async () => {
  const api = page();
  const val = 'graph "A" `B` “C”\n' + "x".repeat(100);
  const button = { closest: () => ({ querySelector: () => ({ dataset: { val } }) }) };
  await acts["draw-it"]("", button, api);
  expect(vi.mocked(ask).mock.calls[0]?.[1]).toBe("Draw this diagram as one complete SVG in an svg block. Its text begins with “graph A B C " + "x".repeat(68) + "”.");
});

import { rulesAgain } from "../../../src/console/assets/chat/record.js";
import { newRules, wholeActs } from "../../../src/console/assets/chat/whole.js";

test.each([true, false])("a new chat reads its set-up again when the tools still fit (%s)", async fits => {
  const api = page(), setup = { name: "Desk", tools: "workspace", provider: "stub", toolNames: ["fs.read"], toolsDigest: fits ? "new" : "old" };
  const can = { providers: [{ id: "stub" }], scope: { ready: true, digest: "new" } };
  api.set({ open: "new", chat: null, setup, tune: { "chat.helpers": false }, can: { scope: { digest: "old" } } });
  vi.spyOn(server, "setups").mockResolvedValue([setup]);
  vi.mocked(options).mockResolvedValue(can);
  await rulesAgain(api);
  const start = vi.mocked(openChat).mock.calls[0]?.[3];
  expect(start).toMatchObject({ can, start: fits ? { setup, folder: "new" } : { notice: expect.stringContaining("starts without") } });
  expect(start).not.toHaveProperty("start.tune");
});

test("new rules wait for the answer to finish", async () => {
  vi.useFakeTimers();
  try {
    const api = page();
    api.set({ can: { scope: { digest: "old" } } });
    vi.mocked(now).mockReturnValue({ busy: true } as never);
    vi.mocked(options).mockResolvedValue({ scope: { digest: "new" } });
    await rulesAgain(api);
    expect(options).not.toHaveBeenCalled();
    vi.mocked(now).mockReturnValue({ busy: false } as never);
    await vi.advanceTimersByTimeAsync(500);
    expect(openChat).toHaveBeenCalledOnce();
  } finally { vi.useRealTimers(); }
});

test("the copy sends the refused question with its files and choices", async () => {
  const api = page(), task = { ...api.state.chat.task, title: "Work", sessionId: "one", tools: "workspace", toolsDigest: "old" };
  const can = { scope: { ready: true, digest: "new" } }, files = [{ name: "notes.txt", text: "Hello" }];
  const choices = { way: "plan", beforePlan: "ask-all", web: true, tune: { "chat.effort": "low" } };
  api.set({ can, chat: { task }, ...choices, fail: { kind: "newRules" }, sent: { text: "Read this", files } });
  vi.mocked(now).mockReturnValue({ task, can, turns: [{ steps: [], pictures: [] }] } as never);
  vi.mocked(act).mockResolvedValue({ taskId: "next" });
  vi.mocked(openChat).mockImplementation(async () => { api.set({ open: "next", chat: { task: { taskId: "next" } }, heldQuestion: "Read this", way: null, web: false, tune: {} }); });
  vi.spyOn(bar, "write").mockImplementation(() => {});
  await wholeActs["new-rules"]("", {}, api);
  expect(act).toHaveBeenCalledWith(task, "fork", { clientRequestId: requestId, whole: true, newTools: true, replaces: true });
  // The last value keeps what the person typed since then in the field.
  expect(ask).toHaveBeenCalledExactlyOnceWith(api, "Read this", files, undefined, false, false, false, true);
  expect(api.state).toMatchObject(choices);
});

test("a chat with a matching list needs no copy", () => {
  const task = { title: "Desk", tools: "workspace", sessionId: "one", toolsDigest: "now" };
  expect(newRules({ task, can: { scope: { ready: true, digest: "now" } }, turns: [{}] })).toBeFalsy();
});

test("a refused copy of a plan keeps the person's question", async () => {
  const api = { ...page(), ask: vi.fn() };
  vi.mocked(act).mockRejectedValue({ code: "NATIVE_COPY_REFUSED", message: "Try again" });
  await wholeActs["after-plan"]("", { elements: { words: { value: "Which file?" } } }, api);
  expect(api.state).toMatchObject({ afterPlan: "Which file?" });
  expect(ask).not.toHaveBeenCalled();
});

test.each(["reach", "pages", "ownYes"])("the signature stands even when the question has ended (%s)", async kind => {
  vi.stubGlobal("FormData", class { getAll() { return []; } });
  const api = page();
  vi.mocked(apiNativeRequest).mockResolvedValue({ words: [], weaker: [], also: [] });
  api.set({ decisions: { step: { screen: { alone: { program: "notes" } } } } });
  if (kind === "pages") await look({ pages: true }, "", api);
  else {
    await everyChatActs[kind === "reach" ? "rule-sites" : "own-yes"]("step", {}, api);
    expect(String(api.show.mock.calls[0])).toContain("may ask");
  }
  api.set({ decisions: {} });
  await everyChatActs.sign("", {}, api);
  expect(api.toast).toHaveBeenCalledWith("AMC signed the change. It may ask you about this step again.");
});

test("a change of rules clears the folder names from the list and previous search", async () => {
  const { rulesAgain } = await import("../../../src/console/assets/chat/record.js");
  const api = page(), can = { scope: { digest: "next", ready: true } };
  api.set({ can: { scope: { digest: "first", ready: true } }, readFolders: { first: "Garden" }, said: { hits: [{ readFolder: "Garden" }] } });
  vi.mocked(options).mockResolvedValue(can);
  await rulesAgain(api);
  expect(openChat).toHaveBeenCalledWith(api, "first", "replaceState", { can, start: {} });
  flow.takeRules(api, can);
  expect(api.state).toMatchObject({ readFolders: null, said: null });
});

import * as sheet from "../../../src/console/assets/look/parts/ways.js";
import { connect } from "../../../src/console/assets/chat/connect.js";
import { pageActs } from "../../../src/console/assets/chat/pages.js";
import { recheck } from "../../../src/console/assets/chat/record.js";
import { takeAlong } from "../../../src/console/assets/chat/servers.js";

test.each<[string, (api: ReturnType<typeof page>) => Promise<unknown>]>([
  ["a person reads the status again", api => recheck("", null, api)],
  ["another AI is connected", api => connect(api, { then: () => undefined })],
  ["AMC may open pages", api => pageActs.pageSwitchYes("", null, api)],
  ["a question takes tool programs along", api => takeAlong(api, {} as never)]
])("the old name of a folder goes when new rules arrive (%s)", async (_, arrive) => {
  const api = page(), { task } = api.state.chat, can = { scope: { digest: "next", ready: true }, pages: {} };
  api.set({ can: { scope: { digest: "first", ready: true } }, readFolders: { first: "Garden" }, said: { hits: [{ readFolder: "Garden" }] },
    served: [{ id: "project:notes", on: true }], chat: { task, events: [{ kind: "tool", readFolder: "Garden" }] } });
  vi.mocked(options).mockResolvedValue(can);
  vi.spyOn(flow, "leave").mockImplementation(() => {});
  vi.spyOn(flow, "learnMore").mockResolvedValue(undefined);
  vi.spyOn(server, "read").mockImplementation(async (_id, _from, known) => known ?? { task, events: [] });
  vi.spyOn(server, "signKept").mockResolvedValue(undefined);
  vi.spyOn(sheet, "openWays").mockResolvedValue(undefined);
  await arrive(api);
  expect(api.state).toMatchObject({ can });
  expect(JSON.stringify(api.state)).not.toContain("Garden");
});

test("rules that a new chat has read meanwhile stay", async () => {
  const api = page(), setup = { name: "Desk", tools: "none", provider: "stub" };
  api.set({ open: "new", chat: null, setup, can: { scope: { digest: "old" } } });
  vi.mocked(options).mockResolvedValue({ providers: [{ id: "stub" }], scope: { ready: true, digest: "new" } });
  vi.spyOn(server, "setups").mockImplementation(async () => { api.set({ can: { scope: { digest: "newest" } } }); return [setup]; });
  await rulesAgain(api);
  expect(openChat).not.toHaveBeenCalled();
});
