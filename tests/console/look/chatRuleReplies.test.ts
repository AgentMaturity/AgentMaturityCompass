import { afterEach, expect, test, vi } from "vitest";
import { acts } from "../../../src/console/assets/chat/answers.js";
import { ask } from "../../../src/console/assets/chat/ask.js";
import { everyChatActs, look } from "../../../src/console/assets/chat/always.js";
import { now, openChat } from "../../../src/console/assets/chat/flow.js";
import { neededActs } from "../../../src/console/assets/chat/needed.js";
import { act, options } from "../../../src/console/assets/chat/server.js";
import { apiNativeRequest } from "../../../src/console/assets/api.js";
import { readApi } from "../../../src/console/assets/hpKit.js";

vi.mock("../../../src/console/assets/api.js", async original => ({ ...await original<object>(), apiNativeRequest: vi.fn() }));
vi.mock("../../../src/console/assets/hpKit.js", async original => ({ ...await original<object>(), readApi: vi.fn() }));
vi.mock("../../../src/console/assets/chat/ask.js", async original => ({ ...await original<object>(), ask: vi.fn(), newNumber: () => "copy" }));
vi.mock("../../../src/console/assets/chat/bar.js", async original => ({ ...await original<object>(), draft: vi.fn(), field: vi.fn(), keepDraft: vi.fn() }));
// Without the original: flow.js and the scripts around it import each other, and a script that the original loads would keep the original.
vi.mock("../../../src/console/assets/chat/flow.js", () => ({ now: vi.fn(() => ({ turns: [] })), openChat: vi.fn(), put: vi.fn(), refresh: vi.fn() }));
vi.mock("../../../src/console/assets/chat/marks.js", async original => ({ ...await original<object>(), pinAlong: vi.fn() }));
vi.mock("../../../src/console/assets/chat/server.js", async original => ({ ...await original<object>(), act: vi.fn(), options: vi.fn() }));
afterEach(() => { vi.resetAllMocks(); vi.unstubAllGlobals(); });

function page() {
  vi.stubGlobal("document", { getElementById: () => null });
  const task = { taskId: "first", revision: 1, state: "idle", handed: { kind: "question", questions: [{ command: "pwd" }] } };
  const state = { open: task.taskId, chat: { task } };
  const set = (patch: object) => Object.assign(state, patch);
  return { state, set, draw: vi.fn(set), me: { userId: "reader" }, show: vi.fn(), shut: vi.fn(), toast: vi.fn() };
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
  expect(act).toHaveBeenCalledWith(task, "fork", archived ? { clientRequestId: "copy", words: true, upTo: undefined, stepsStay: true }
    : { clientRequestId: expect.any(String), whole: true });
  expect(String((api.state as { next?: unknown }).next)).toContain("Open the old chat");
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
