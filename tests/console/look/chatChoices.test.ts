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

const recapView = (age: number, size = 3) => ({
  task: { taskId: "notes", revision: 3 },
  turns: Array.from({ length: size }, (_, i) => ({ at: new Date(Date.now() - age).toISOString(), you: "Question " + (i + 1) }))
});
const away = 3 * 3_600_000 + 1;

test("on return the recap shows the last question and offers to ask for more", async () => {
  const { stands } = await import("../../../src/console/assets/chat/stands.js");
  expect(stands(recapView(away - 2))).toBe("");
  expect(stands(recapView(away, 2))).toBe("");
  const view = recapView(away);
  const text = String(stands({ ...view, touched: { of: "notes 3", count: 2 } }));
  for (const phrase of ["Question 3", "2 files changed", "Ask the AI for more"]) expect(text).toContain(phrase);
  expect(text).not.toContain("Question 2");
});

test("a viewer sees the recap without a button or a guessed count for an unreadable folder", async () => {
  const { stands } = await import("../../../src/console/assets/chat/stands.js");
  const text = String(stands({ ...recapView(away), readOnly: true, touched: { of: "notes 3", failed: true, count: 0 } }));
  expect(text).toContain("Question 3");
  expect(text).not.toMatch(/file changed|Ask the AI/);
});

test.each([
  [{ approvals: [{ approvalRequestId: "id" }] }, "waits for a yes"],
  [{ handed: { kind: "plan" } }, "has a plan for you"],
  [{ handed: { kind: "question" } }, "asks you something"]
] as const)("even a short chat says when it %s", async (waiting, words) => {
  const { stands } = await import("../../../src/console/assets/chat/stands.js");
  const view = recapView(away, 1);
  expect(String(stands({ ...view, task: { ...view.task, ...waiting } }))).toContain(words);
});

test.each(["Cmd", "Ctrl", "middle", "plain", "menu"])("%s opens the chosen chat in the right window", async press => {
  const { acts, hearBeside } = await import("../../../src/console/assets/chat/beside.js");
  const link = { click: vi.fn(), remove: vi.fn() }, shut = vi.fn(), append = vi.fn();
  const surface = Object.assign(new EventTarget(), { createElement: () => link, body: { append },
    closest: (selector: string) => selector === ".c-open[data-val]" ? { dataset: { val: "program:notes" } } : null });
  vi.stubGlobal("document", surface);
  const controller = new AbortController();
  hearBeside(controller.signal);
  if (press === "menu") {
    acts.beside(null, null, { shut, state: { open: "program:notes" } });
    expect(shut).toHaveBeenCalledOnce();
  } else {
    const event = Object.assign(new Event(press === "middle" ? "auxclick" : "click", { cancelable: true }),
      { metaKey: press === "Cmd", ctrlKey: press === "Ctrl", button: press === "middle" ? 1 : 0 });
    surface.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(press !== "plain");
  }
  controller.abort();
  expect(link.click).toHaveBeenCalledTimes(press === "plain" ? 0 : 1);
  if (press !== "plain") {
    expect(append).toHaveBeenCalledWith(expect.objectContaining({ href: "./chat?chat=notes", target: "_blank", rel: "noopener" }));
    expect(link.remove).toHaveBeenCalledOnce();
  }
});

test.each([
  ["forget", "Delete this chat"],
  ["archive", "Close for good"],
  ["end", "End it"]
])("while names are covered %s offers to uncover them before asking for a decision on %s", async way => {
  const { acts } = await import("../../../src/console/assets/chat/answers.js");
  const ask = vi.fn(), notice = vi.fn();
  vi.stubGlobal("document", { documentElement: { dataset: { covered: "" } } });
  vi.stubGlobal("dispatchEvent", notice);
  await acts.gone(way, null, { ask, state: { chat: { task: { taskId: "one" } } } });
  expect(ask).not.toHaveBeenCalled();
  expect(notice).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ type: "amc-covered" }));
});

test("the memory box gives the local program's advice even without a chat limit", async () => {
  const { apiNativeRequest } = await import("../../../src/console/assets/api.js");
  const { memoryActs } = await import("../../../src/console/assets/chat/memory.js");
  const task = { taskId: "local-chat", provider: "ollama", model: "local", memory: { size: null, shortened: [] } };
  const state = { open: task.taskId, chat: { task, events: [] } }, parts = { mine: 1, told: 2, tools: 0, pictures: 0, answers: 0 };
  const advice = "This AI holds only 4,096 tokens at once now. Choose a model that can hold more.";
  for (const littleRoom of [advice, undefined]) {
    const place = { innerHTML: "" };
    vi.stubGlobal("document", { ...document, getElementById: (id: string) => id === "c-parts" ? place : null });
    vi.mocked(apiNativeRequest).mockResolvedValueOnce({ parts, littleRoom });
    const show = vi.fn();
    await memoryActs.memory("", { closest: () => true }, { state, show });
    const page = String(show.mock.calls[0]![0]) + place.innerHTML;
    expect(page.split(advice)).toHaveLength(littleRoom ? 2 : 1);
    expect(page.includes("AMC does not know how much")).toBe(!littleRoom);
    expect(page).toContain("What fills it");
  }
});

test("the chat menu asks for plans only with an account", async () => {
  const { apiNativeRequest } = await import("../../../src/console/assets/api.js");
  const { fillYours } = await import("../../../src/console/assets/chat/a4/yours.js");
  const setup = await import("../../../src/console/assets/chat/setup.js");
  const agents = vi.spyOn(setup, "readAgents").mockResolvedValue([]);
  const request = vi.mocked(apiNativeRequest).mockClear().mockResolvedValue({ items: [] });
  vi.stubGlobal("document", { ...document, createElement: () => ({}) });
  const menu = (me: object, demo = false) => fillYours({ me, state: { agent: "default", can: { demo } } });
  try {
    await menu({ thisComputer: true, roles: ["OPERATOR"] });
    await menu({ userId: "local-demo", roles: ["OWNER"] }, true);
    expect(request).not.toHaveBeenCalled();
    for (const role of ["OPERATOR", "OWNER"]) {
      request.mockClear();
      await menu({ userId: "person", roles: [role] });
      expect(request).toHaveBeenCalledExactlyOnceWith("/api/v1/a4/inbox");
    }
  } finally { agents.mockRestore(); request.mockReset(); }
});
