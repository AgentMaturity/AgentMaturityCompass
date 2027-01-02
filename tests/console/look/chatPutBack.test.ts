import { afterEach, expect, test, vi } from "vitest";
import { apiNativeRequest } from "../../../src/console/assets/api.js";
import { putBackActs } from "../../../src/console/assets/changes/putBack.js";
import { act, chats, read } from "../../../src/console/assets/chat/server.js";

vi.mock("../../../src/console/assets/api.js", () => ({ apiNativeRequest: vi.fn() }));
vi.mock("../../../src/console/assets/chat/bar.js", () => ({ keepDraft: vi.fn(), draft: () => "" }));
vi.mock("../../../src/console/assets/chat/ask.js", () => ({ newNumber: () => "request" }));
vi.mock("../../../src/console/assets/chat/server.js", () => ({ act: vi.fn(), canMove: () => true, chats: vi.fn(async () => []), read: vi.fn() }));
afterEach(() => { vi.unstubAllGlobals(); vi.resetAllMocks(); });

const plan = { files: [{ path: "note<1>", what: "back", later: [3] }], head: "first", stays: [], otherSteps: 0 };
const both = { ...plan, files: [...plan.files, { path: "second", what: "gone", later: [3] }] };
const task = { taskId: "chat", revision: 3 };
const events = [{ kind: "user", text: "First" }, { kind: "assistant", text: "One" }, { kind: "user", text: "Second" }];
function page() {
  const form = { elements: { password: { value: "fixture" }, back: { value: "both" } }, addEventListener: vi.fn(), querySelectorAll: () => [] };
  vi.stubGlobal("document", { querySelector: () => form });
  vi.stubGlobal("location", { pathname: "/console/changes", assign: vi.fn() });
  const api = { state: { scope: "answer", answer: "2" }, me: {}, show: vi.fn(), say: vi.fn(), toast: vi.fn(), shut: vi.fn(), draw: vi.fn() };
  vi.mocked(read).mockResolvedValue({ task, events });
  const actions = putBackActs({ chat: "chat", agent: "default", reload: async () => ({}) });
  return { api, form, actions };
}

test("files and chat use the later files on the list and the words before the selected question", async () => {
  const { api, form, actions } = page();
  vi.mocked(apiNativeRequest).mockResolvedValueOnce(plan).mockResolvedValueOnce(both).mockResolvedValueOnce({ files: both.files.map(file => ({ ...file, done: true })) });
  vi.mocked(act).mockResolvedValueOnce({ taskId: "copy" });
  await actions["h-back"]("", undefined, api);
  const content = String(api.show.mock.calls[0]![0]);
  expect(content).toContain("note&lt;1&gt;");
  expect(content).toContain("second");
  expect(content).toContain("You go on in a new chat with your questions and the finished answers before question 2. The steps stay in this chat, and this chat stays in your list.");
  await actions["h-yes"]("", form, api);
  expect(apiNativeRequest).toHaveBeenLastCalledWith("/api/v1/changes/put-back", expect.objectContaining({ body: {
    chat: "chat", answer: 2, onward: true, files: ["note<1>", "second"], password: "fixture", head: plan.head
  } }));
  expect(act).toHaveBeenCalledWith(task, "fork", { clientRequestId: "request", words: true, upTo: 1, stepsStay: true });
});

test("a later answer that put every file back still leaves the choice to go back in the chat", async () => {
  const { api, actions } = page();
  vi.mocked(apiNativeRequest).mockResolvedValueOnce({ ...plan, files: [{ ...plan.files[0], what: "already" }] })
    .mockRejectedValueOnce({ code: "CHANGES_NONE" });
  await actions["h-back"]("", undefined, api);
  expect(api.show).toHaveBeenCalledOnce();
  expect(String(api.show.mock.calls[0]![0])).toContain("Only the chat");
});

test("a changed chat needs a new list before any choice", async () => {
  const { api, actions } = page();
  vi.mocked(apiNativeRequest).mockResolvedValueOnce(plan).mockRejectedValueOnce({ code: "CHANGES_MOVED", message: "Open it again." });
  await actions["h-back"]("", undefined, api);
  expect(api.show).not.toHaveBeenCalled();
  expect(api.toast).toHaveBeenCalledWith("Open it again.", { stay: true });
});

test("Put it back links to the other chat still writing here", async () => {
  const { api, actions } = page();
  vi.mocked(chats).mockResolvedValue([{ ...task, state: "running" }, { taskId: "second", title: "Notes", state: "running" }]);
  vi.mocked(apiNativeRequest).mockRejectedValueOnce({ code: "CHANGES_LIVE_WRITER" });
  await actions["h-back"]("", undefined, api);
  expect(String(api.toast.mock.calls[0]![0])).toContain('“<span data-named>Notes</span>” still works in this folder');
  const link = String(api.toast.mock.calls[0]![1].button);
  expect(link).toContain("Open that chat");
  expect(link).toContain("./chat?chat=second");
});
