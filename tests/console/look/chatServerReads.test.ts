/** What the chat page asks for and keeps when the person moves between chats. */
import { afterEach, expect, test, vi } from "vitest";
import { apiGet, apiNativeRequest } from "../../../src/console/assets/api.js";
import * as page from "../../../src/console/assets/chat/server.js";

const me = vi.hoisted(() => ({ userId: "reader", roles: ["OWNER"], nativeCsrfToken: "fixture" }));
vi.mock("../../../src/console/assets/api.js", async original => ({
  ...await original<object>(), getCurrentUser: () => me, apiGet: vi.fn(), apiNativeRequest: vi.fn(), withBase: (path: string) => path
}));
const request = vi.mocked(apiNativeRequest), get = vi.mocked(apiGet);
afterEach(() => { vi.resetAllMocks(); vi.useRealTimers(); vi.unstubAllGlobals(); });

const id = "a".repeat(64), native = { taskId: id, agentId: "default", userId: me.userId, revision: 4, title: "Accounts" };
const terminal = "11111111-2222-4333-8444-555555555555", memory = { answersLeftOut: [{ message: 3, count: 2 }] };
const agent = "?agentId=default", path = "/api/v1/native-tasks/" + id;

test("a terminal chat keeps its count in the list until a copy opens", async () => {
  const chat = { number: terminal, messages: 3, name: "Ledger", state: "closed", ai: { provider: "ollama", model: "desk" } };
  request.mockResolvedValueOnce({ chats: [chat], notes: [], readFolders: {} }).mockResolvedValueOnce({ chat, memory, events: [], droppedEvents: 0 });
  expect((await page.terminalChats(() => true)).tasks[0]).not.toHaveProperty("memory");
  const opened = await page.read(terminal);
  expect(opened.task).toMatchObject({ taskId: terminal, terminal: "closed", memory });
  expect(page.canMove(opened.task)).toBe(false);
  const other = { ...native, agentId: "finance" };
  const list = async () => {
    request.mockResolvedValueOnce({ tasks: [native, other, { ...native, userId: "elsewhere" }] }).mockResolvedValueOnce({ tasks: [{ taskId: id }] });
    return (await page.allChats(me, true)).tasks;
  };
  request.mockResolvedValueOnce({ state: "failed" });
  await page.goOnHere(terminal, "first");
  // An older list can arrive after the person opened this chat.
  request.mockResolvedValueOnce({ chats: [], notes: [], readFolders: {} });
  await page.terminalChats(() => false);
  expect(await list()).toEqual([native, { taskId: "program:" + id }, opened.task]);
  expect(page.chatsWithAgents()).toEqual([other]);
  request.mockResolvedValueOnce({ ...native, state: "idle" });
  await page.goOnHere(terminal, "second");
  expect(await list()).toEqual([native, { taskId: "program:" + id }]);
});

test("new events bring the latest count, while older events keep their original numbers", async () => {
  const task = { ...native, state: "running", validation: { status: "not-requested", checks: [] }, validationOutputs: [],
    history: { status: "authenticated", backend: "sqlite", eventCount: 10, message: "Ready" }, approvals: [], canResume: true,
    archived: false, verification: "not-verified", resumeBlockedReason: null, firstCursor: 1, nextCursor: 1, droppedEvents: 0 };
  const asked = { cursor: 1, evidence: "committed", kind: "user", text: "Next", message: 3 };
  const reply = { cursor: 2, evidence: "committed", kind: "assistant", text: "Done" };
  request.mockResolvedValueOnce({ task, events: [asked], truncated: false })
    .mockResolvedValueOnce({ task: { ...task, nextCursor: 2, memory }, events: [reply], truncated: false })
    .mockResolvedValueOnce({ task, events: [asked], truncated: false });
  const start = await page.read(id), next = await page.read(id, 0, start);
  expect(next).toMatchObject({ task: { memory }, events: [asked, reply] });
  expect(await page.earlierPart(task, 2)).toEqual({ events: [asked], more: false });
  expect(request.mock.calls.map(([url]) => url)).toEqual(["cursor=0", "cursor=1", "before=2"].map(query => path + agent + "&" + query));
});

test("a moving record can settle, a long chat and another person's chat give a refusal", async () => {
  vi.useFakeTimers();
  const unavailable = (tooLong: boolean) => ({ task: { ...native, history: { status: "unavailable", tooLong, message: "Too long" } } });
  request.mockResolvedValueOnce(unavailable(false)).mockResolvedValueOnce({ task: native }).mockResolvedValueOnce(unavailable(true))
    .mockResolvedValueOnce({ task: { ...native, userId: "other" } });
  const opened = page.read(id);
  await vi.advanceTimersByTimeAsync(300);
  expect(await opened).toEqual({ task: native });
  await expect(page.read(id)).rejects.toMatchObject({ code: "NATIVE_CHAT_TOO_LONG" });
  await expect(page.read(id)).rejects.toThrow("does not match");
  await expect(page.read("short")).rejects.toMatchObject({ status: 404 });
  expect(request).toHaveBeenCalledTimes(4);
});

test("using a short form carries the revision and the session proof, while reading one needs only its number", async () => {
  get.mockResolvedValueOnce(me);
  await page.checkVisit();
  request.mockResolvedValueOnce(me).mockRejectedValueOnce({ code: "NATIVE_CSRF_REQUIRED" }).mockResolvedValueOnce(me)
    .mockResolvedValueOnce({ ...native, memory }).mockResolvedValueOnce({ parts: { answers: 6 } }).mockResolvedValueOnce({ words: "Done" });
  await page.options();
  expect(await page.act(native, "shorten", { message: 4 })).toEqual({ ...native, memory });
  for (const n of [2, 4]) expect(request).toHaveBeenNthCalledWith(n, path + "/shorten" + agent,
    { method: "POST", nativeCsrfToken: me.nativeCsrfToken, body: { message: 4, expectedRevision: 4 } });
  expect(await page.partsOfMemory(native)).toEqual({ parts: { answers: 6 } });
  expect(await page.shortForm(native, "a/b")).toEqual({ words: "Done" });
  expect(request.mock.calls.slice(-2).map(([url]) => url)).toEqual([path + "/memory" + agent, path + "/memory" + agent + "&short=a%2Fb"]);
});

test("reading a helper chat keeps its address separate from the chat it came from", async () => {
  const helper = "program:" + id;
  expect(await page.discover({ thisComputer: true })).toMatchObject({ account: true });
  request.mockRejectedValueOnce({ code: "HTTP_ERROR" }).mockResolvedValueOnce({ task: { ...native, state: "stopped" } })
    .mockResolvedValueOnce({ taskId: id, revision: 4, state: "ready" });
  expect(await page.discover(me)).toEqual({ notice: "AMC could not check the helpers on this computer." });
  expect(page.unreadHelpers({ status: 403 })).toBe("");
  const opened = await page.read(helper);
  expect(opened.task.taskId).toBe(helper);
  expect(page.liveAddress(helper)).toBe("/api/v1/program-chats/" + id + "/live");
  expect(page.liveAddress(id)).toBe(path + "/live" + agent);
  const review = { reviewId: terminal, digest: "b".repeat(64) };
  expect(await page.programAction(opened.task, "resume", review)).toMatchObject({ taskId: helper, revision: 4, state: "ready" });
  expect(request).toHaveBeenLastCalledWith("/api/v1/program-chats/" + id + "/resume",
    expect.objectContaining({ method: "POST", body: { expectedRevision: 4, ...review } }));
  await expect(page.read("program:bad")).rejects.toThrow("Unknown helper chat");
});

test("the chat's agent and the selected part travel with each reading", async () => {
  request.mockResolvedValue({});
  await page.rows(id, "answer"); await page.toldFor(id, 3); await page.chatFile(id, "json");
  await page.chatMarks(); await page.askDeletion(id); await page.fileNames("my copy");
  await page.wholeResult(id, "line/3"); await page.chatDraft(id, "team"); await page.nextAi(id);
  expect(request.mock.calls.map(([url]) => url)).toEqual([
    path + "/timeline" + agent + "&answer=answer", "/api/v1/told?chat=" + id + "&question=3", "/api/v1/chats/" + id + "/page" + agent + "&as=json",
    "/api/v1/chats/marks" + agent, "/api/v1/chats/" + id + "/delete-words" + agent, "/api/v1/native-tasks/files" + agent + "&copy=my%20copy",
    path + "/output" + agent + "&locator=line%2F3", path + "/draft?agentId=team", path + "/next" + agent
  ]);
  expect(() => page.chatDraft("../")).toThrow("Open the chat again");
  get.mockResolvedValueOnce({ monitorKeyFingerprint: "monitor" });
  expect(await page.signedRecord("a/b")).toEqual({ fingerprint: "monitor", text: JSON.stringify({ monitorKeyFingerprint: "monitor" }, null, 2) });
  expect(get).toHaveBeenCalledWith("/api/v1/evidence/sessions/a%2Fb/export?format=json");
});

test("the page selects the right message, saved questions and available skills for a chat", async () => {
  request.mockResolvedValueOnce({ turns: [{ turn: 1, lines: ["First"] }, { turn: 3, lines: ["Third"] }] })
    .mockResolvedValueOnce({ settings: [{ id: "start.questions", value: ["Q"] }] })
    .mockResolvedValueOnce({ skills: [{ state: "off" }, { state: "ready" }] }).mockResolvedValueOnce({ setups: ["Writer"] });
  expect(await page.used(id, 3)).toEqual(["Third"]);
  expect(await page.keptQuestions()).toEqual(["Q"]);
  expect(await page.skills()).toEqual([{ state: "ready" }]);
  expect(await page.setups()).toEqual(["Writer"]);
  await page.keepQuestions([]);
  expect(request).toHaveBeenLastCalledWith("/api/v1/settings", expect.objectContaining({ method: "PATCH", body: { values: { "start.questions": null } } }));
});

test("the question, search words and names stay in request bodies, with confirmation to delete", async () => {
  request.mockResolvedValue({});
  expect(page.canMove(native)).toBe(true);
  expect(page.canForget({ here: true })).toBe(false);
  await page.begin({ prompt: "Total?" }); await page.rename(native, "Budget"); await page.keepMarks({ [id]: { pinned: true } });
  await page.searchSaid("Balance", id); await page.deleteWords(id);
  expect(request.mock.calls.map(([url, options]) => [url, options])).toEqual([
    ["/api/v1/native-tasks", expect.objectContaining({ body: { agentId: "default", prompt: "Total?" } })],
    [path + "/title" + agent, expect.objectContaining({ body: { title: "Budget" } })],
    ["/api/v1/chats/marks", expect.objectContaining({ body: { chats: { [id]: { pinned: true } } } })],
    ["/api/v1/chats/search" + agent + "&everyAgent=true", expect.objectContaining({ body: { words: "Balance", after: id } })],
    ["/api/v1/chats/" + id + "/delete-words" + agent, expect.objectContaining({ body: { confirmed: true } })]
  ]);
});

test("model choices belong to the selected company or plan", async () => {
  const models = [{ id: "first" }, { id: "next" }];
  request.mockResolvedValueOnce({ models }).mockResolvedValueOnce({ models }).mockResolvedValueOnce({ models: [] });
  expect(await page.modelsOf("openai-responses")).toEqual({ models });
  expect(request).toHaveBeenCalledWith("/api/v1/a4/connections/keys", expect.objectContaining({ body: { action: "models", provider: "openai" } }));
  expect(await page.modelsOf("chatgpt")).toEqual({ models, suggested: "first" });
  await expect(page.modelsOf("chatgpt")).rejects.toMatchObject({ code: "A4_CHATGPT_SIGN_IN" });
});
