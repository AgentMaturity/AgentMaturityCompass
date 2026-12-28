import { afterEach, expect, test, vi } from "vitest";
import { ask } from "../../../src/console/assets/chat/ask.js";
import { everyChatActs, look } from "../../../src/console/assets/chat/always.js";
import { openChat } from "../../../src/console/assets/chat/flow.js";
import { neededActs } from "../../../src/console/assets/chat/needed.js";
import { act, options } from "../../../src/console/assets/chat/server.js";
import { apiNativeRequest } from "../../../src/console/assets/api.js";
import { readApi } from "../../../src/console/assets/hpKit.js";

vi.mock("../../../src/console/assets/api.js", () => ({ apiNativeRequest: vi.fn() }));
vi.mock("../../../src/console/assets/hpKit.js", () => ({ readApi: vi.fn() }));
vi.mock("../../../src/console/assets/chat/ask.js", () => ({ ask: vi.fn(), newNumber: () => "copy" }));
vi.mock("../../../src/console/assets/chat/bar.js", () => ({ draft: vi.fn(), field: vi.fn(), keepDraft: vi.fn() }));
vi.mock("../../../src/console/assets/chat/flow.js", () => ({ now: () => ({ turns: [] }), openChat: vi.fn(), put: vi.fn() }));
vi.mock("../../../src/console/assets/chat/marks.js", () => ({ pinAlong: vi.fn() }));
vi.mock("../../../src/console/assets/chat/server.js", () => ({ act: vi.fn(), options: vi.fn() }));
afterEach(() => { vi.resetAllMocks(); vi.unstubAllGlobals(); });

function page() {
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
  expect(openChat).toHaveBeenCalledWith(api, "copy", "replaceState");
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
