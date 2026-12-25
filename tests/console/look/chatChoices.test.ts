import { afterEach, beforeEach, expect, test, vi } from "vitest";

const prefs = vi.hoisted(() => new Map<string, unknown>());
vi.mock("../../../src/console/assets/choices.js", () => ({ chosen: (id: string) => prefs.get(id), chosenHere: () => Object.fromEntries(prefs) }));
vi.mock("../../../src/console/assets/chat/menus.js", async original => ({ ...await original<object>(), readFirst: vi.fn() }));
vi.mock("../../../src/console/assets/api.js", async original => ({ ...await original<object>(), apiNativeRequest: vi.fn() }));

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("document", { title: "Chat", readyState: "loading", addEventListener: vi.fn(), querySelector: () => null, getElementById: () => null, documentElement: { dataset: {} }, body: { dataset: {} } });
  vi.stubGlobal("window", { addEventListener: vi.fn(), location: { pathname: "/console/chat", search: "" } });
  vi.stubGlobal("addEventListener", vi.fn());
  vi.stubGlobal("location", window.location);
  vi.stubGlobal("isSecureContext", true);
});
afterEach(() => { prefs.clear(); vi.useRealTimers(); vi.unstubAllGlobals(); });

test("a new chat begins with the folder and way the person chose when both are allowed", async () => {
  const { startWith } = await import("../../../src/console/assets/chat/start.js");
  const can = { scope: { ways: ["plan"], ready: true, digest: "rules" }, providers: [{ id: "anthropic", tools: true }] };
  const ai = { provider: "anthropic" };
  expect(startWith({ can }, ai)).toMatchObject({ folder: null, work: false });
  prefs.set("start.folder", true).set("start.way", "plan");
  expect(startWith({ can }, ai)).toMatchObject({ folder: "rules", work: true, way: "plan" });
  expect(startWith({ can: { ...can, demo: true } }, ai).folder).toBeNull();
});

test("tips can go away, and the person's keys count only when the browser leaves them free", async () => {
  const { tip } = await import("../../../src/console/assets/home/tips.js");
  const { ownKeys } = await import("../../../src/console/assets/look/ownKeys.js");
  const home = { me: { userId: "one", roles: [] }, now: Date.now(), offline: false };
  expect(String(tip(home))).toContain("Tip of the day");
  prefs.set("start.tips", false).set("keys.own", { "new-chat": "mod+shift+y", "next-chat": "mod+w" });
  expect(tip(home)).toBe("");
  expect(ownKeys()).toEqual({ "new-chat": "mod+shift+y" });
});

test("the memory indicator can show even a short chat, or stay hidden", async () => {
  const { ring } = await import("../../../src/console/assets/chat/memory.js");
  const chat = { memory: { used: 200, size: 1000 } };
  expect(ring(chat)).toBe(false);
  prefs.set("look.memory", "always");
  expect(String(ring(chat))).toContain("Memory 20 percent full");
  prefs.set("look.memory", "never");
  expect(ring({ memory: { used: 950, size: 1000 } })).toBe(false);
});

test("the screen reader can announce just that an answer is there", async () => {
  const { lastWords } = await import("../../../src/console/assets/chat/aloud.js");
  const end = () => lastWords(1, "First\n\nSecond", { name: "Sam", plain: true });
  expect(end()).toBeNull();
  prefs.set("look.read-out", "there");
  expect(end()).toBe("Sam has answered. 2 paragraphs.");
});

test("the page follows new text by choice and speaks with a local voice at the chosen speed", async () => {
  const { along, readingActs, silence } = await import("../../../src/console/assets/chat/reading.js");
  const scrollBy = vi.fn(), speak = vi.fn(), voice = { name: "Two", lang: "en", localService: true };
  vi.stubGlobal("document", { querySelector: (selector: string) => selector === ".c-scroll" ? { scrollBy, getBoundingClientRect: () => ({ bottom: 40 }) } : null,
    getElementById: () => ({ textContent: "Hello", getBoundingClientRect: () => ({ bottom: 80 }) }) });
  vi.stubGlobal("speechSynthesis", { getVoices: () => [{ ...voice, name: "One" }, voice], speak, cancel: vi.fn() });
  vi.stubGlobal("SpeechSynthesisUtterance", class extends EventTarget {});
  along(() => {});
  expect(scrollBy).not.toHaveBeenCalled();
  prefs.set("look.follow", "follow").set("look.voice", "Two").set("look.voice-speed", 1.5);
  along(() => {});
  expect(scrollBy).toHaveBeenCalledWith({ top: 74, behavior: "instant" });
  const task = { taskId: "program:one", helperId: "codex", revision: 1, state: "ready" };
  const events = [{ cursor: 1, turn: 1, kind: "question", text: "Hi" }, { cursor: 2, turn: 1, kind: "answer", text: "Hello" }];
  await readingActs.aloud(0, null, { state: { open: task.taskId, times: [], ai: task, chat: { task, events } }, shut: vi.fn() });
  expect(speak).toHaveBeenCalledWith(expect.objectContaining({ voice, rate: 1.5 }));
  silence();
});

test("only a site on the person's list starts a read on paste", async () => {
  const { pageTyped } = await import("../../../src/console/assets/chat/pages.js");
  const typed = "https://www.example.org/one", set = vi.fn();
  const paste = () => pageTyped({ inputType: "insertFromPaste" }, { state: { typed, can: { pages: { available: true } } }, set });
  paste();
  expect(set).not.toHaveBeenCalled();
  prefs.set("ai.read-pages-from", ["example.org"]);
  paste();
  expect(set).toHaveBeenCalledWith({ pageAt: { asked: typed, reading: true } });
});

test("the spelling choice reaches the message field", async () => {
  const { bar } = await import("../../../src/console/assets/chat/bar.js");
  for (const [how, value] of [["on", "true"], ["off", "false"]]) {
    prefs.set("keys.spelling", how);
    expect(String(bar({ can: { providers: [] }, files: [], typed: "", ai: { helperId: "local" }, programs: {}, settings: {} }, true))).toContain(`spellcheck="${value}"`);
  }
});

test("putting away a chat explains the chosen time for keeping its words", async () => {
  const { acts } = await import("../../../src/console/assets/chat/answers.js");
  prefs.set("list.words-go-after", "7");
  const ask = vi.fn();
  await acts.gone("archive", null, { ask, state: { chat: { task: { taskId: "one" } }, sorted: { here: false } } });
  expect(ask.mock.calls[0]?.[1]).toContain("After 7 days AMC deletes its words");
});

test("kept questions come from the account", async () => {
  const { apiNativeRequest } = await import("../../../src/console/assets/api.js");
  const { keptQuestions } = await import("../../../src/console/assets/chat/server.js");
  vi.mocked(apiNativeRequest).mockResolvedValueOnce({ settings: [{ id: "start.questions", value: ["What changed?"] }] });
  expect(await keptQuestions()).toEqual(["What changed?"]);
  expect(apiNativeRequest).toHaveBeenCalledWith("/api/v1/settings");
});
