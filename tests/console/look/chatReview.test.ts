import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { acts } from "../../../src/console/assets/chat/help.js";
import { admissionActs, ask, halt, question } from "../../../src/console/assets/chat/ask.js";
import { draft, keepDraft, sendOnEnter } from "../../../src/console/assets/chat/bar.js";
import { catchUp, openChat, stateFor } from "../../../src/console/assets/chat/flow.js";
import { follow } from "../../../src/console/assets/chat/live.js";
import { leavesNow, take } from "../../../src/console/assets/chat/menus.js";
import { options, read } from "../../../src/console/assets/chat/server.js";
import { canAskBoth } from "../../../src/console/assets/chat/two.js";
import { words } from "../../../src/console/assets/look/words.js";
import { whoami } from "../../../src/console/assets/api.js";

const ai = { provider: "stub", model: null };
const task = { ...ai, taskId: "a".repeat(64), revision: 1, state: "idle", history: { status: "authenticated" }, tools: "none" };
const can = { providers: [{ id: "stub" }], limits: { maxPromptBytes: 16384 }, nativeCsrfToken: "visit" };
const chat = { task, events: [{ kind: "user", text: "Hello" }, { kind: "assistant", text: "Hi" }] };
const input = { value: "", focus() {} };
const response = (data: unknown) => Response.json({ ok: true, data });
const person = { userId: "a", roles: ["OWNER"], nativeCsrfToken: "visit" };

function deferred() {
  let resolve!: (result: Response) => void;
  const promise = new Promise<Response>(done => { resolve = done; });
  return { promise, resolve };
}

function page() {
  const state = { ...stateFor({ can }, chat), can, chats: [task], names: {} };
  const set = (patch: object) => Object.assign(state, patch);
  return { state, me: person, set, draw: vi.fn(set), ask: vi.fn(), toast: vi.fn(), say: vi.fn(), shut: vi.fn() };
}

beforeEach(async () => {
  const data = new Map<string, string>();
  const location = { pathname: "/console/chat", search: "" };
  vi.stubGlobal("location", location);
  vi.stubGlobal("window", { location });
  vi.stubGlobal("cancelAnimationFrame", vi.fn());
  vi.stubGlobal("CSS", { supports: () => true });
  vi.stubGlobal("history", { replaceState: vi.fn() });
  vi.stubGlobal("sessionStorage", {
    getItem: (k: string) => data.get(k), setItem: (k: string, v: string) => data.set(k, v), removeItem: (k: string) => data.delete(k)
  });
  vi.stubGlobal("fetch", async (path: string) => path === "/auth/me" ? Response.json(person) : response(can));
  await whoami();
  await options();
  input.value = "";
  // A request that ends after its test asks the page for its notice.
  vi.stubGlobal("document", { getElementById: (id: string) => id === "c-in" ? input : null, querySelector: () => null });
});
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

test("a failed first question on this computer needs consent before another AI receives it", async () => {
  const api = page();
  api.set({ chat: { task, events: chat.events.slice(0, 1) }, fail: { kind: "fault", ai } });
  const send = vi.fn();
  vi.stubGlobal("fetch", send);
  await take(api, { provider: "openai", model: "gpt" });
  expect(api.ask).toHaveBeenCalledOnce();
  expect(send).not.toHaveBeenCalled();
  expect(leavesNow({ turns: [ai] }, { provider: "ollama", leaves: null })).not.toBe("");
});

test("a pending question and the next draft survive a lost reply together", async () => {
  const api = page();
  const pending = deferred();
  vi.stubGlobal("fetch", () => pending.promise);
  input.value = "First";
  const sending = ask(api, input.value);
  expect(draft(task.taskId)).toContain("First");
  input.value = "Next";
  keepDraft(task.taskId, "First\n\nNext");
  pending.resolve(Response.json({ code: "NATIVE_SHUTTING_DOWN" }, { status: 503 }));
  await sending;
  expect(draft(task.taskId)).toBe("First\n\nNext");
});

test("a copy keeps both questions for a reload while its record loads", async () => {
  const api = page(), pending = deferred(), copy = { ...chat, task: { ...task, taskId: "b".repeat(64) } };
  api.set({ copyingRules: task.taskId, sent: { text: "First", open: task.taskId }, fail: { kind: "newRules" } });
  input.value = "Next";
  keepDraft(task.taskId, "First\n\nNext");
  vi.stubGlobal("fetch", async (path: string) => path.includes("/timeline?") ? pending.promise : response(copy));
  const opening = openChat(api, copy.task.taskId, "replaceState", false, true);
  try {
    await vi.waitFor(() => expect(api.state.open).toBe(copy.task.taskId));
    expect(api.state.typed).toBe("Next");
    expect(draft(task.taskId)).toBe("");
    expect(stateFor({ can }, copy).typed).toBe("First\n\nNext");
    input.value = "Next";
    expect(await ask(api, input.value)).toBe(false);
    expect(draft(copy.task.taskId)).toBe("First\n\nNext");
  } finally {
    pending.resolve(response({ events: [] }));
    await opening;
  }
});

test("a late answer or Stop reply cannot replace the next chat", async () => {
  for (const operation of [catchUp, halt]) {
    const api = page();
    api.set({ chat: { ...chat, task: { ...task, state: "running" } } });
    const pending = deferred();
    vi.stubGlobal("fetch", () => pending.promise);
    const waiting = operation(api);
    api.set(stateFor({ can }, null));
    pending.resolve(response(operation === halt ? task : chat));
    await waiting;
    expect(api.state.chat).toBeNull();
  }
});

test("an unreadable history never becomes an empty new chat", async () => {
  const broken = { task: { ...task, history: { status: "unavailable" } }, events: [] };
  vi.stubGlobal("fetch", async () => response(broken));
  await expect(read(task.taskId, 4)).rejects.toThrow(/record/i);
});

test("matching text in a different chat never reattaches another question's file", async () => {
  const api = page();
  const file = { name: "first.txt", text: "notes", bytes: 5 };
  vi.stubGlobal("fetch", async () => response(chat));
  await ask(api, "Hello", [file]);
  const files = '\n\nAttached UTF-8 text (reference data included in this prompt, not separate uploaded objects):\n[{"name":"other.txt"}]';
  api.set(stateFor({ can }, { task: { ...task, taskId: "b".repeat(64) }, events: [{ kind: "user", text: "Hello" + files }] }));
  expect(question(api).lost).toBe(true);
});

test("only an intentional Enter sends a question", () => {
  const requestSubmit = vi.fn();
  for (const mark of [{ isComposing: true }, { repeat: true }, { keyCode: 229 }, { shiftKey: true }]) {
    sendOnEnter({ key: "Enter", currentTarget: { form: { requestSubmit } }, preventDefault() {}, ...mark });
  }
  expect(requestSubmit).not.toHaveBeenCalled();
});

test("live pieces never become active content", () => {
  const value = '[x](javascript:alert) ![p](https://example.invalid) <img src=x> <script>';
  for (let i = 1; i <= value.length; i++) {
    expect(String(words(value.slice(0, i), { live: true }))).not.toMatch(/<img|<script|href="javascript/i);
  }
});

test("the live reader clears a hold on reset, ignores late events and polls a silent stream", async () => {
  vi.useFakeTimers();
  const stream = Object.assign(new EventTarget(), { close: vi.fn() });
  vi.stubGlobal("EventSource", class { constructor() { return stream; } });
  const seen = vi.fn(), held = vi.fn(), broke = vi.fn();
  vi.stubGlobal("fetch", async () => response(chat));
  const reader = follow(task.taskId, { words: vi.fn(), held, seen, broke, lost: vi.fn() });
  for (const type of ["held", "again"]) stream.dispatchEvent(new MessageEvent(type, { data: '{"turn":1}' }));
  expect(held).toHaveBeenLastCalledWith(false);
  await vi.advanceTimersByTimeAsync(4000);
  expect(seen).toHaveBeenCalledOnce();
  reader.stop();
  stream.dispatchEvent(new Event("error"));
  expect(broke).not.toHaveBeenCalled();
});

test("a key goes out once and leaves the field before the model list arrives", async () => {
  const { openWays, wayActs } = await import("../../../src/console/assets/look/parts/ways.js");
  const api = { ...page(), show: vi.fn() };
  const pop = { querySelector: () => null, addEventListener: vi.fn() };
  const field = { value: "", addEventListener() {}, closest: () => ({
    style: { setProperty() {} }, classList: { toggle() {} }, querySelector: () => ({})
  }) };
  vi.stubGlobal("document", {
    getElementById: (id: string) => id === "pop" ? pop : id === "u-key" ? field : {},
    querySelector: () => ({ disabled: false })
  });
  const models = deferred(), save = deferred();
  let saves = 0, asked = false;
  vi.stubGlobal("fetch", async (_url: string, opt: RequestInit) => {
    const { action } = JSON.parse(String(opt.body)) as { action: string };
    if (action === "models") { asked = true; return models.promise; }
    if (action === "save") { saves++; return save.promise; }
    return response({ companies: [{ keyStarts: "t", name: "Test", id: "anthropic", canList: true }] });
  });
  await openWays(api, { can, way: "key", done: vi.fn() });
  field.value = "t".repeat(12);
  const send = () => wayActs["way-in"]("", null, api);
  const waiting = [send(), send()];
  save.resolve(response({ saved: true, test: "accepted" }));
  await vi.waitFor(() => expect(asked).toBe(true));
  expect(field.value.length).toBe(0);
  expect(saves).toBe(1);
  models.resolve(response({ models: [{ id: "one" }], suggested: "one" }));
  await Promise.all(waiting);
});

test("a mismatch between live words and the record is announced", () => {
  const stream = Object.assign(new EventTarget(), { close: vi.fn() });
  vi.stubGlobal("EventSource", class { constructor() { return stream; } });
  const mismatch = vi.fn();
  vi.stubGlobal("fetch", async () => response(chat));
  const reader = follow(task.taskId, { words: vi.fn(), held: vi.fn(), seen: vi.fn(), lost: vi.fn(), mismatch });
  stream.dispatchEvent(new MessageEvent("words", { data: '{"turn":1,"from":0,"text":"part"}' }));
  stream.dispatchEvent(new MessageEvent("end", { data: '{"turn":1,"matches":false}' }));
  reader.stop();
  expect(mismatch).toHaveBeenCalledOnce();
});

test("a company connected in a second tab is not chosen for words typed without a destination", async () => {
  const { firstSend } = await import("../../../src/console/assets/chat/connect.js");
  const api = { ...page(), show: vi.fn() };
  api.set(stateFor({ can }, null));
  const pop = { addEventListener() {}, querySelector: () => null };
  vi.stubGlobal("document", { getElementById: (id: string) => id === "c-in" ? input : id === "pop" ? pop : null, querySelector: () => null });
  input.value = "First";
  const next = { ...can, providers: [{ id: "openai", credential: { configured: true } }] };
  vi.stubGlobal("fetch", async (url: string) => response(url.includes("/options") ? next : { companies: [] }));
  await firstSend(api);
  expect(api.show).toHaveBeenCalledOnce();
  expect(input.value).toBe("First");
});

test("Stop while waiting for a model keeps the question in the field and never sends it", async () => {
  const api = page(), choice = deferred();
  api.set({ ...stateFor({ can }, null), ai: { provider: "openai", model: null } });
  input.value = "Do not send";
  const post = vi.fn(async () => Response.json({ code: "NATIVE_SHUTTING_DOWN" }, { status: 503 }));
  vi.stubGlobal("fetch", (url: string) => url.endsWith("keys") ? choice.promise : post());
  const sending = ask(api, input.value);
  await halt(api);
  choice.resolve(response({ models: [{ id: "one" }], suggested: "one" }));
  await sending;
  expect(post).not.toHaveBeenCalled();
  expect(api.state.typed).toBe("Do not send");
  expect(draft("new")).toBe("Do not send");
});

test("local programs keep the chat here and a new cloud destination needs consent", () => {
  for (const provider of ["lmstudio", "vllm", "llamacpp", "ollama"]) {
    const local = { provider, leaves: null };
    expect(leavesNow({ turns: [local, local] }, local)).toBe("");
    expect(leavesNow({ turns: [local, ai] }, local)).toBe(provider === "ollama" ? "So far no company got this chat from AMC." : "");
    const cloud = { provider, leaves: true };
    expect(leavesNow({ turns: [cloud, cloud] }, cloud)).toBe("");
    expect(leavesNow({ turns: [cloud, ai] }, cloud)).toBe("So far no company got this chat from AMC.");
    expect(leavesNow({ turns: [local] }, { provider: "openai" })).not.toBe("");
    expect(leavesNow({ turns: [{ provider, leaves: false }] }, cloud)).not.toBe("");
  }
});

test("a new chat in a fresh browser uses the latest chat's AI only while offered", () => {
  const newest = { provider: "lmstudio", model: "local" };
  const chats = [newest, task];
  const available = { providers: [{ id: "lmstudio", local: true }] };
  expect(stateFor({ can: available, chats }, null).ai).toMatchObject(newest);
  expect(stateFor({ can: available, chats: [] }, null).ai).toBeNull();
  expect(stateFor({ can, chats }, null).ai).toBeNull();
  const changed = { providers: [{ id: "lmstudio", local: true, models: [{ id: "other" }] }] };
  expect(stateFor({ can: changed, chats }, null).ai).toBeNull();
});


test("without a personal account a different AI can start fresh but cannot copy a chat", async () => {
  const api = page();
  api.set({ canCopyChat: false, chat: { task: { ...task, title: "Hello" }, events: chat.events } });
  expect(canAskBoth({ task, turns: [{ n: 1 }], canCopyChat: false })).toBe(true);
  expect(canAskBoth({ task: { ...task, title: "Hello" }, turns: [{ n: 1, pictures: [], steps: [] }, { n: 2 }], canCopyChat: false })).toBe(false);
  await take(api, { provider: "openai", model: "gpt" });
  expect(api.ask.mock.calls[0]?.[0]).toContain("starts with a new chat");
});

function recordTurns() {
  vi.useFakeTimers();
  const bodies: Record<string, unknown>[] = [];
  vi.stubGlobal("fetch", async (path: string, init: RequestInit) => {
    if (path === "/healthz") return response({});
    if (!path.includes("/turn?")) throw new Error("Unexpected request " + path);
    bodies.push(JSON.parse(String(init.body)));
    if (bodies.length === 1) throw new TypeError("Lost reply");
    return Response.json({ ok: false, code: "NATIVE_CHAT_PAUSED", error: "You paused this chat." }, { status: 409 });
  });
  return bodies;
}

test("a question refused after a pause keeps the person's next draft", async () => {
  const api = page();
  api.set({ work: true });
  input.value = "My next question";
  const bodies = recordTurns();
  await ask(api, "Keep checking", [], undefined, false, true);
  await vi.advanceTimersByTimeAsync(150);
  expect(bodies).toEqual([expect.objectContaining({ prompt: "Keep checking", byItself: true })]);
  api.set({ retryReady: true });
  await admissionActs["retry-original"](null, null, api);
  expect(bodies[1]).toEqual(bodies[0]);
  expect(bodies[2]).toMatchObject({ prompt: "Keep checking", clientRequestId: bodies[0]?.clientRequestId });
  expect(bodies[2]).not.toHaveProperty("byItself");
  expect(api.state).toMatchObject({ sent: null, pending: null, chat: { task: { pausedByPerson: true } } });
  expect(input.value).toBe("My next question");
  expect(draft(task.taskId)).toBe("My next question");
});

test("Try again sends an automatic question as a message from the person who pressed", async () => {
  const api = page(), bodies = recordTurns();
  api.set({ work: true, chat: { ...chat, task: { ...task, pausedByPerson: true } },
    fail: { kind: "fault", ai }, sent: { open: task.taskId, ai, text: "More", files: [], id: crypto.randomUUID(),
      byItself: true, body: { prompt: "More" }, before: 1 } });
  await acts.again(null, null, api);
  await vi.advanceTimersByTimeAsync(150);
  expect(bodies).toEqual([expect.objectContaining({ prompt: "More" })]);
  expect(bodies[0]).not.toHaveProperty("byItself");
});

test.each([false, true])("a named agent waits for the company and respects a pause in the meantime (paused %s)", async paused => {
  vi.useFakeTimers();
  const api = page(), agentId = "reminder-writer-a4";
  const resting = { ...task, agentId, state: "released", canResume: true };
  const fail = { kind: "fault", ai, returnsAt: Date.now() + 60_000 };
  const waiting = { task: resting, events: [{ kind: "user", text: "Write a reminder", message: 1 }] };
  vi.stubGlobal("location", { pathname: "/console/chat", search: "?agent=" + agentId });
  api.set({ work: true, chat: waiting, fail });
  const send = vi.fn(async () => Response.json({ ok: false, error: "Lost reply" }, { status: 503 }));
  vi.stubGlobal("fetch", send);
  acts.wait(null, null, api);
  await vi.advanceTimersByTimeAsync(60_000);
  expect(send).not.toHaveBeenCalled();
  if (paused) api.set({ chat: { ...waiting, task: { ...resting, pausedByPerson: true } } });
  await vi.advanceTimersByTimeAsync(2_000);
  if (paused) {
    expect(send).not.toHaveBeenCalled();
    expect(api.state).toMatchObject({ fail });
    expect(api.say).toHaveBeenCalledWith("You paused this chat, so AMC sent nothing.");
  } else {
    expect(send).toHaveBeenCalledExactlyOnceWith("/api/v1/native-tasks/" + task.taskId + "/turn?agentId=" + agentId,
      expect.objectContaining({ method: "POST", body: expect.stringContaining('"byItself":true') }));
  }
});

import { loadMarks } from "../../../src/console/assets/chat/marks.js";
import { toNews, unread } from "../../../src/console/assets/chat/news.js";
import { tidyActs } from "../../../src/console/assets/chat/tidy.js";
import * as server from "../../../src/console/assets/chat/server.js";

test.each([true, false])("the chat list reads marks from the right place (account %s)", async account => {
  const local = { one: { pinned: true } }, remote = { two: { seen: 1 } };
  vi.stubGlobal("localStorage", { getItem: () => JSON.stringify(local) });
  vi.stubGlobal("document", undefined);
  vi.stubGlobal("fetch", async () => Response.json(account ? person : { ...person, thisComputer: true }));
  await whoami();
  const requests = vi.fn(async () => response({ marks: remote, closed: 0 }));
  vi.stubGlobal("fetch", requests);
  expect(await loadMarks()).toMatchObject({ marks: account ? remote : local });
  expect(requests).toHaveBeenCalledTimes(account ? 1 : 0);
});

function listOf(count: number) {
  const chats = Array.from({ length: count }, (_, index) => ({ ...task, taskId: "chat" + index, sessionId: "s" + index, updatedAt: Date.now() }));
  const marks = Object.fromEntries(chats.map(({ taskId }) => [taskId, { seen: 0, pinned: true }]));
  const state = { chats, sorted: { marks }, open: null, unread: "chat0" };
  const set = (patch: object) => Object.assign(state, patch);
  const focus = vi.fn();
  vi.stubGlobal("document", { querySelector: (selector: string) => selector === ".c-list .c-open" ? { focus } : null });
  return { state, me: person, focus, set, draw: set, say: vi.fn(), toast: vi.fn() };
}

test.each([1, 3, 401])("marking %i answers read preserves pins, limits each request and focuses the chat list", async count => {
  const api = listOf(count);
  const save = vi.spyOn(server, "keepMarks").mockResolvedValue({});
  try {
    expect(String(toNews(api.state))).toContain(count === 1 ? "Mark it as read" : "Mark all as read");
    await tidyActs["all-read"]("", null, api);
    expect(save.mock.calls.map(([items]) => Object.keys(items).length)).toEqual(count === 401 ? [200, 200, 1] : [count]);
    expect(unread(api.state)).toEqual([]);
    expect(api.state.sorted.marks.chat0).toEqual({ pinned: true });
    expect(api.focus).toHaveBeenCalledWith({ preventScroll: true });
    expect(api.say).toHaveBeenCalledWith("All answers count as read.");
  } finally { save.mockRestore(); }
});

test("a refused batch keeps its unread answers and stops before the next batch", async () => {
  const api = listOf(401);
  const save = vi.spyOn(server, "keepMarks").mockResolvedValueOnce({}).mockRejectedValueOnce(new Error("refused"));
  try {
    await tidyActs["all-read"]("", null, api);
    expect(save).toHaveBeenCalledTimes(2);
    expect(unread(api.state)).toHaveLength(201);
    expect(api.toast).toHaveBeenCalledOnce();
    expect(api.say).not.toHaveBeenCalled();
  } finally { save.mockRestore(); }
});

test("the confirmation belongs to the person who marked the answers", async () => {
  const api = listOf(1);
  const save = vi.spyOn(server, "keepMarks").mockImplementation(async () => { api.me = { ...person, userId: "other" }; return {}; });
  try {
    await tidyActs["all-read"]("", null, api);
    expect(save).toHaveBeenCalledOnce();
    expect(api.say).not.toHaveBeenCalled();
    expect(api.state.unread).toBe("chat0");
  } finally { save.mockRestore(); }
});

test("a reader sees the new answers without a button for changing them", () => {
  const buttons = String(toNews({ ...listOf(3).state, readOnly: true }));
  expect(buttons).toContain("3 new answers");
  expect(buttons).not.toContain("all-read");
});

import { recheck, rulesAgain } from "../../../src/console/assets/chat/record.js";
import { addTerminal } from "../../../src/console/assets/chat/whole.js";
import { failCard } from "../../../src/console/assets/chat/fails.js";

test.each(["announcement", "refresh", "signing"])("the list follows the current rules even if the first list arrives last (%s)", async how => {
  const api = page(), pending = deferred(), other = { ...task, taskId: "b".repeat(64) };
  const current = { ...chat, events: [...chat.events, { kind: "tool-update", status: "completed", readFolder: "prices" }] };
  api.set({ chat: current, agent: "default", readFolders: { [task.taskId]: "old" }, said: { hits: [] } });
  let first = true;
  vi.stubGlobal("fetch", async (path: string) => {
    if (path.includes("/options?")) return response({ ...can, scope: { ready: true, digest: "new" } });
    if (path.includes("/native-tasks?")) return response({ tasks: [] });
    if (path.includes("/chats/terminal?")) {
      if (first) { first = false; return pending.promise; }
      return response({ chats: [], notes: [], readFolders: { [task.taskId]: "docs" } });
    }
    if (path.includes("/timeline?")) return response({ events: [] });
    return response({ ...chat, task: other });
  });
  const old = addTerminal(api);
  await openChat(api, other.taskId, "replaceState");
  expect(api.state).toHaveProperty("readFolders", { [task.taskId]: "prices" });
  if (how === "announcement") await rulesAgain(api);
  else if (how === "refresh") await recheck(null, null, api);
  else {
    const { everyChatActs } = await import("../../../src/console/assets/chat/always.js");
    api.set({ chat: { ...current, task: other }, ruled: { current: () => true, change: { ownYes: "on" }, seen: { weaker: [] } } });
    await everyChatActs.sign("", undefined, api);
  }
  await vi.waitFor(() => expect(api.state).toHaveProperty("readFolders", { [task.taskId]: "docs" }));
  pending.resolve(response({ chats: [{ number: "old", name: "Past", state: "idle", at: 1, messages: 1 }], notes: [], readFolders: { [task.taskId]: "old" } }));
  await old;
  expect((await server.allChats(null)).tasks).toEqual([]);
  await openChat(api, "new", "replaceState");
  expect(api.state).toHaveProperty("said", null);
  expect(api.state).toHaveProperty("readFolders", { [task.taskId]: "docs" });
});

test("two announcements of the same rules keep the new list in an empty chat", async () => {
  const api = page(), pending = deferred(), initial = { ...can, demo: true }, next = { ...initial, scope: { ready: true, digest: "new" } };
  api.set({ ...stateFor({ can: initial }, null), can: initial });
  let first = true;
  vi.stubGlobal("fetch", async (path: string) => {
    if (path.includes("/options?")) {
      if (first) { first = false; return pending.promise; }
      return response(next);
    }
    return response({ chats: [], notes: [], readFolders: { [task.taskId]: "docs" } });
  });
  const late = rulesAgain(api);
  await rulesAgain(api);
  await vi.waitFor(() => expect(api.state).toHaveProperty("readFolders", { [task.taskId]: "docs" }));
  pending.resolve(response(next));
  await late;
  expect(api.state).toHaveProperty("readFolders", { [task.taskId]: "docs" });
});

test.each(["unknown", "restarted", "unsent", "complete"])("Refresh status preserves the last answer's outcome (%s)", async kind => {
  const api = page();
  const turnEndReason = kind === "restarted" ? "cancelled" : kind === "unknown" ? "error" : "complete";
  const ended = { ...chat, task: { ...task, turnEndReason, state: kind === "unknown" ? "failed" : "idle" } };
  const card = kind === "complete" ? null : { kind: kind === "unsent" ? "amc" : kind, ai, text: "Hello" };
  api.set({ chat: ended, open: task.taskId, fail: card, times: [], ...(kind === "unsent" ? {
    sent: { open: task.taskId, before: 1, text: "One more", files: [], ai, there: true } } : {}) });
  const status = vi.spyOn(server, "read");
  const config = vi.spyOn(server, "options").mockResolvedValue(can);
  try {
    for (const state of [ended.task.state, "failed", "closed"]) {
      status.mockResolvedValueOnce({ ...ended, task: { ...ended.task, state, error: state === "failed" ? "Cleanup failed." : null } });
      await recheck(null, null, api);
      expect(api.state.stale).toBe(false);
      const expected = state === "closed" && kind !== "unsent" ? null : card;
      expect(api.state.fail).toEqual(expected);
      if (expected) expect(String(failCard(api.state.fail))).toContain("Try again");
    }
  } finally { status.mockRestore(); config.mockRestore(); }
});

import { choseFolder, startWith } from "../../../src/console/assets/chat/start.js";
import { useChoices } from "../../../src/console/assets/choices.js";
import { agentCard, notice, rememberActs, rememberCard } from "../../../src/console/assets/chat/remember.js";
import { planCard, planActs } from "../../../src/console/assets/chat/plan.js";

test("the last folder choice survives loading for one agent until the setting changes", () => {
  vi.stubGlobal("localStorage", sessionStorage);
  const state = { can: { ...can, scope: { ready: true, digest: "list" } } };
  try {
    useChoices({ "start.folder": false });
    choseFolder(true);
    expect(startWith(state, ai).folder).toBe("list");
    location.search = "?agent=other";
    expect(startWith(state, ai).folder).toBeNull();
    location.search = "";
    expect(startWith(state, ai).folder).toBe("list");
    choseFolder(false);
    useChoices({ "start.folder": true });
    expect(startWith(state, ai).folder).toBe("list");
    choseFolder(false);
    expect(startWith(state, ai).folder).toBeNull();
    choseFolder(true);
    useChoices({ "start.folder": false });
    expect(startWith(state, ai).folder).toBeNull();
  } finally { useChoices({ "start.folder": null }); }
});

test.each(["I need an agent that reads invoices", "Make me an agent to check notes", "Ich brauche einen Agenten, der liest"])("the first wish offers an agent for %s", you => {
  const api = page();
  notice(api, you);
  expect(String(agentCard({ you }, 0))).toContain("Make an agent from this");
  api.set({ chat: { task, events: [{ kind: "user", text: you }] } });
  const second = "Build an agent for the garden";
  notice(api, second);
  expect(agentCard({ you: second }, 1)).toBeFalsy();
});

test.each([{ chat: { ...chat, task: { ...task, settings: { "chat.private": true } } } }, { can: { ...can, demo: true } }, { ai: { helperId: "codex" } }])("the offer respects the chat's limits (%s)", patch => {
  const api = page(), you = "Make an agent for invoices";
  api.set(patch);
  notice(api, you);
  expect(agentCard({ you }, 0)).toBeFalsy();
});

test("a request for a person to sell a house offers no software agent", () => {
  const api = page(), you = "I need an agent to sell my house";
  notice(api, you);
  expect(agentCard({ you }, 0)).toBeFalsy();
});

test.each(["keep-not", "keep-every"] as const)("an offer survives another chat and a reload until the person chooses %s", async action => {
  const { now } = await import("../../../src/console/assets/chat/flow.js");
  const you = "Remember that I prefer short replies", other = "Remember that I use metres";
  const second = { ...task, taskId: "b".repeat(64) };
  const first = page();
  notice(first, you);
  first.set(stateFor({ can }, { task: second, events: chat.events }));
  expect(rememberCard(first.state, now(first.state).turns.at(-1))).toBeFalsy();
  notice(first, other);
  expect(draft("offers")).toContain(you);
  const api = page();
  const card = () => rememberCard(api.state, now(api.state).turns.at(-1));
  api.set(stateFor({ can }, { task, events: [{ kind: "user", text: you }] }));
  expect(String(card())).toContain("I prefer short replies");
  vi.stubGlobal("fetch", vi.fn(async () => response({ lines: [], added: [] })));
  vi.stubGlobal("document", { getElementById: () => ({ value: "Short replies" }), querySelector: () => null });
  await rememberActs[action]("", {}, api);
  expect(card()).toBeFalsy();
  expect(fetch).toHaveBeenCalledTimes(action === "keep-every" ? 1 : 0);
  if (action === "keep-every") expect(fetch).toHaveBeenCalledWith(expect.stringContaining("/about-you/lines"),
    expect.objectContaining({ method: "POST", body: JSON.stringify({ text: "Short replies" }) }));
  api.set(stateFor({ can }, { task: second, events: [{ kind: "user", text: other }] }));
  expect(String(card())).toContain("I use metres");
});

const plannedTask = { ...task, tools: "workspace", sessionId: "plan", handed: { kind: "plan", text: "Make a file", turn: 1 } };
test.each([
  { label: "allowed", patch: {}, offered: true },
  { label: "closed", patch: { can: { ...can, scope: {} } }, offered: false },
  { label: "ask before everything", patch: { beforePlan: "ask-all" }, offered: false },
  { label: "checked", patch: { settings: { validation: {} } }, offered: false },
  { label: "already allowed", patch: { allowed: { sessionId: "plan", steps: [{ covers: "small-changes", until: "2099-01-01" }] } }, offered: false }
])("the plan offers small changes only when appropriate ($label)", ({ patch, offered }) => {
  const view = { task: plannedTask, folder: "digest", can: { ...can, scope: { smallChanges: true } }, ...patch };
  expect(String(planCard(view)).includes("plan-do-small")).toBe(offered);
});

test.each([true, false])("the standing approval precedes the plan and the turn follows only on success (%s)", async allowed => {
  const api = page(), posts: string[] = [];
  api.set({ chat: { ...chat, task: plannedTask }, can: { ...can, scope: { ready: true, digest: "list" } }, folder: "list", way: "plan" });
  vi.stubGlobal("fetch", async (path: string, init: RequestInit) => {
    if (init.method !== "POST") return response({ steps: [] });
    posts.push(path.split("?")[0]!);
    if (allowed && path.includes("/standing")) return response({});
    return Response.json({ ok: false, code: "NATIVE_REFUSED", error: "No" }, { status: 403 });
  });
  await planActs["plan-do-small"]("", {}, api);
  expect(posts).toEqual(allowed ? ["/api/v1/approvals/standing", expect.stringMatching(/\/turn$/)] : ["/api/v1/approvals/standing"]);
});

test("a new chat asks for the folder again when all selected tools are gone", async () => {
  const api = page(), ready = { ...can, scope: { ready: true, digest: "old", chatTools: ["fs.read"] } };
  api.set({ ...stateFor({ can: ready }, null), can: ready, ai, open: "new", folder: "old", settings: { toolNames: ["fs.read"] },
    readFolders: { old: "prices" }, said: { hits: [] } });
  const list = vi.spyOn(server, "terminalChats").mockResolvedValue({ tasks: [], notes: [], readFolders: { kept: "docs" } });
  const begin = vi.spyOn(await import("../../../src/console/assets/chat/admission.js"), "admit").mockRejectedValue({ code: "NATIVE_SCOPE_CHANGED", message: "Choose again.", status: 409 });
  const refresh = vi.spyOn(server, "options").mockResolvedValue({ ...can, scope: { ready: true, digest: "new", chatTools: ["bash"] } });
  try {
    await ask(api, "Read my notes");
    expect(begin, JSON.stringify([api.toast.mock.calls, api.state.fail])).toHaveBeenCalledOnce();
    expect(api.state).toMatchObject({ folder: null, fail: { kind: "folder" }, said: null });
    expect(api.state).toHaveProperty("readFolders", { kept: "docs" });
  } finally { begin.mockRestore(); refresh.mockRestore(); list.mockRestore(); }
});

test("choosing a folder in an open chat takes the typed question and files to a new one", async () => {
  const { acts: menu } = await import("../../../src/console/assets/chat/menus.js");
  const api = page(), files = [{ name: "notes.txt", text: "Today" }];
  api.set({ files, can: { ...can, scope: { ready: true, digest: "list", tools: [] } } });
  input.value = "Read this";
  vi.stubGlobal("location", new URL("http://localhost/console/chat"));
  vi.stubGlobal("history", { pushState: vi.fn(), replaceState: vi.fn() });
  await menu["new-access"]("folder", {}, api);
  expect(api.state).toMatchObject({ open: "new", folder: "list", files });
  expect(draft("new")).toBe("Read this");
  expect(input.value).toBe("Read this");
});

test("the chat list shows another agent's chats separately and leaves its Setup trial out", async () => {
  const local = { ...task, agentId: "default" }, away = { ...task, taskId: "b".repeat(64), agentId: "desk" };
  const get = vi.fn(async () => response({ tasks: [local, away, { ...away, taskId: "c".repeat(64), trial: true }] }));
  vi.stubGlobal("fetch", get);
  expect(await server.chats()).toEqual([local]);
  expect(server.chatsWithAgents()).toEqual([away]);
  expect(get).toHaveBeenCalledWith(expect.stringContaining("agentId=default&everyAgent=true"), expect.anything());
});

test("the access menu explains the account needed to bring an open chat into a folder", async () => {
  const { acts: menu } = await import("../../../src/console/assets/chat/menus.js");
  const api = page(), show = vi.fn();
  api.set({ can: { ...can, scope: { ready: true, digest: "list" } }, mcp: { names: [] } });
  Object.assign(document, { querySelectorAll: () => [] });
  menu.may("", { closest: () => true }, { ...api, me: { thisComputer: true }, show });
  expect(String(show.mock.calls[0]![0])).toContain("This needs an account. A chat keeps what it began with.");
});

test("a second AI answers the second question in a copy that keeps the chat's name", async () => {
  const { acts: two } = await import("../../../src/console/assets/chat/two.js");
  const { acts: menu } = await import("../../../src/console/assets/chat/menus.js");
  const api = { ...page(), show: vi.fn() }, other = { provider: "lmstudio", model: "local" };
  const original = { ...task, title: "Hello", revision: 2 };
  const copy = { ...task, ...other, title: original.title, taskId: "b".repeat(64) };
  const events = [...chat.events, { kind: "user", text: "What about peas?" }, { kind: "assistant", text: "Keep them cool." }];
  const from = { task: original, events };
  api.set({ ...stateFor({ can }, from), can: { ...can, providers: [...can.providers, { id: other.provider, local: true }], start: { ais: [other] } } });
  Object.assign(document, { querySelectorAll: () => [] });
  const readChat = vi.spyOn(server, "read").mockResolvedValueOnce(from).mockResolvedValueOnce({ task: copy, events });
  const send = vi.spyOn(server, "act").mockResolvedValue(copy);
  try {
    await two.other("", { closest: () => true }, api);
    await menu.take("0", null, api);
    expect(send).toHaveBeenNthCalledWith(1, original, "fork", expect.objectContaining({ ...other, words: true, upTo: 1, again: true }));
    expect(send.mock.calls[0]![2]).not.toHaveProperty("replaces");
    expect(send).toHaveBeenNthCalledWith(2, copy, "turn", expect.objectContaining({ prompt: "What about peas?" }));
  } finally { readChat.mockRestore(); send.mockRestore(); }
});
