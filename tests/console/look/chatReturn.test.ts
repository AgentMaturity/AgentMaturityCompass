import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { apiNativeRequest } from "../../../src/console/assets/api.js";
import { watchOthers } from "../../../src/console/assets/chat/news.js";
import { chats, checkVisit } from "../../../src/console/assets/chat/server.js";
import { countFiles } from "../../../src/console/assets/chat/stands.js";
import { nameTab } from "../../../src/console/assets/look/notices.js";

vi.mock("../../../src/console/assets/api.js", () => ({ apiNativeRequest: vi.fn() }));
vi.mock("../../../src/console/assets/chat/flow.js", () => ({ now: (state: object) => state }));
vi.mock("../../../src/console/assets/chat/ask.js", () => ({}));
vi.mock("../../../src/console/assets/chat/goOn.js", () => ({}));
vi.mock("../../../src/console/assets/chat/workView.js", () => ({}));
vi.mock("../../../src/console/assets/chat/marks.js", () => ({ marksAgain: vi.fn() }));
vi.mock("../../../src/console/assets/chat/list.js", () => ({}));
vi.mock("../../../src/console/assets/chat/requests.js", () => ({ waitingLine: () => "" }));
vi.mock("../../../src/console/assets/chat/server.js", async importOriginal => ({
  ...await importOriginal<typeof import("../../../src/console/assets/chat/server.js")>(),
  chats: vi.fn(), checkVisit: vi.fn()
}));
beforeEach(() => { vi.useFakeTimers(); vi.stubGlobal("document", { hidden: false, title: "" }); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.resetAllMocks(); });

test("the window title keeps private chat words inside the page", () => {
  nameTab("Ordinary chat", false);
  expect(document.title).toBe("Ordinary chat · AMC");
  nameTab("First private question", true);
  expect(document.title).toBe("Chat · AMC");
});

const first = { taskId: "first", state: "running", revision: 1, updatedAt: 10 };
const done = { ...first, state: "idle", updatedAt: 20 };
function watching() {
  const state = { open: "other", chats: [first], sorted: { marks: { first: { seen: 0 } } } };
  const api = { state, me: {}, draw: vi.fn((patch: object) => Object.assign(state, patch)), toast: vi.fn(), say: vi.fn() };
  watchOthers(api, new AbortController().signal);
  vi.mocked(chats).mockResolvedValue([done]);
  return api;
}
const wake = async () => { vi.setSystemTime(Date.now() + 90_000); await vi.advanceTimersByTimeAsync(5000); };

test("a second sleep with no new answers leaves the first notice alone", async () => {
  const api = watching();
  await wake();
  expect(api.toast).toHaveBeenCalledWith("While you were away: 1 answer is ready.", { stay: true });
  await wake();
  expect(api.toast).toHaveBeenCalledOnce();
});

test("the returning page checks its session before reading other chats", async () => {
  const api = watching();
  vi.mocked(checkVisit).mockRejectedValue(new Error("Session ended"));
  await wake();
  expect(chats).not.toHaveBeenCalled();
  expect(api.draw).not.toHaveBeenCalled();
});

test("a reply to the previous poll cannot roll a newer list back", async () => {
  const api = watching();
  const current = { ...first, revision: 2, updatedAt: 30 };
  api.state.chats = [current];
  await wake();
  expect(api.state.chats).toEqual([current]);
  expect(api.toast).not.toHaveBeenCalled();
});

test("a recap file count belongs to the chat that requested it", async () => {
  const task = { ...done, tools: "workspace" };
  const state = { task, chat: { task }, turns: [{ at: 1 }] };
  const api = { state, me: {}, set: (patch: object) => Object.assign(state, patch), draw: vi.fn() };
  vi.mocked(apiNativeRequest).mockResolvedValue({ files: [{}], otherSteps: 0 });
  const waiting = countFiles(api);
  expect(apiNativeRequest).toHaveBeenCalledOnce();
  state.task = state.chat.task = { ...task, taskId: "other" };
  await waiting;
  expect(api.draw).not.toHaveBeenCalled();
});
