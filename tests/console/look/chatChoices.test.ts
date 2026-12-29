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

test("the memory box counts omitted answers and says which ones the short form could use", async () => {
  const { apiNativeRequest } = await import("../../../src/console/assets/api.js");
  const { memoryActs } = await import("../../../src/console/assets/chat/memory.js");
  const { longLine } = await import("../../../src/console/assets/chat/near.js");
  const { takesPlace } = await import("../../../src/console/assets/chat/shorten.js");
  const parts = { mine: 1, told: 2, tools: 0, pictures: 0, answers: 3 };
  const answersLeftOut = [{ message: 3, count: 2 }, { message: 4, count: 1 }];
  const memory = { size: 8192, used: 4000, shortened: [], long: [{ message: 3, steps: 9 }] };
  const chat = { taskId: "local-chat", provider: "ollama", model: "local", state: "idle", turnEndReason: "complete" };
  const turn = { n: 4, you: "Write a short form of this chat, so that the work can go on with it alone.", say: "One task." };
  const box = async (fields: object, message: number, route: object = {}) => {
    const task = { ...chat, ...route, memory: { ...memory, ...fields } };
    const state = { open: task.taskId, times: [], chat: { task, events: [{ kind: "user", text: turn.you, message }] } };
    const show = vi.fn();
    vi.mocked(apiNativeRequest).mockResolvedValueOnce({ parts });
    await memoryActs.memory("", { closest: () => true }, { state, show });
    return String(show.mock.calls[0]![0]);
  };
  expect(await box({}, 3)).not.toContain("no longer sees");
  const first = await box({ answersLeftOut: answersLeftOut.slice(0, 1) }, 3);
  expect(first).toContain("The AI no longer sees 2 earlier answers.");
  expect(first).toContain("Shorten now");
  const task = { ...chat, memory: { ...memory, answersLeftOut } };
  const line = String(longLine(task, { n: 3 }));
  expect(line).toContain("This answer took 9 steps.");
  expect(line).toContain("The AI no longer sees 2 earlier answers.");
  expect(line).not.toContain("3 earlier answers");
  expect(String(longLine(task, { n: 4 }))).toContain("The AI no longer sees 3 earlier answers.");
  expect(String(longLine(task, { n: 5 }))).toBe("");
  const gone = { answersLeftOut: [{ message: 4, count: 0, shortForm: true }] };
  const words = "The AI no longer sees the short form of this chat. The record and the chat on screen keep everything.";
  expect(await box(gone, 4)).toContain(words);
  expect(String(longLine({ memory: gone }, { n: 4 }))).toContain(words);
  const newer = { ...gone, placed: 7 };
  expect(await box(newer, 7)).toContain("The AI no longer sees an earlier short form of this chat.");
  expect(String(longLine({ memory: newer }, { n: 4 }))).toContain(words);
  const more = { ...newer, answersLeftOut: [...gone.answersLeftOut, { message: 8, count: 1 }] };
  expect(String(longLine({ memory: more }, { n: 8 }))).toContain("The AI no longer sees an earlier short form of this chat and 1 earlier answer.");
  const advice = "When there is still no room, the AI no longer gets its oldest answers.";
  expect(first).toContain(advice);
  for (const provider of ["llamacpp", "lmstudio"]) expect(await box({}, 3, { provider })).toContain(advice);
  for (const route of [{ provider: "anthropic" }, { model: "large:cloud" }, { model: "large-cloud" }, { provider: "vllm" }, { settings: { "chat.shorten": "never" } }]) {
    expect(await box({}, 3, route)).not.toContain(advice);
  }
  vi.stubGlobal("localStorage", { getItem: () => JSON.stringify([{ provider: "ollama", model: "other", leaves: true }]) });
  expect(await box({}, 3, { model: "other" })).not.toContain(advice);
  expect(String(takesPlace(turn, true, { task, busy: false, fail: null, readOnly: false, shortLeft: null }))).toContain("Use it");
  const placed = await box({ answersLeftOut, placed: 4 }, 4);
  expect(placed).toContain("The short form is in its place.");
  expect(placed).toContain("The AI wrote the short form without 3 earlier answers.");
  expect(placed).not.toContain("Shorten now");
  const later = await box({ answersLeftOut: [...answersLeftOut, { message: 5, count: 1 }], placed: 4 }, 5);
  expect(later).toContain("The AI no longer sees 4 earlier answers.");
  expect(later).toContain("The AI wrote the short form without 3 earlier answers.");
});

test("the AI writes a short form first and only Use it puts that answer in place", async () => {
  const { shortenActs, takesPlace } = await import("../../../src/console/assets/chat/shorten.js");
  const ask = await import("../../../src/console/assets/chat/ask.js"), server = await import("../../../src/console/assets/chat/server.js");
  const flow = await import("../../../src/console/assets/chat/flow.js");
  const task = { taskId: "local", provider: "ollama", state: "idle", turnEndReason: "complete", memory: {} };
  const state = { open: task.taskId, times: [], chat: { task, events: [{ kind: "user", text: "Continue", message: 3 }] } };
  const api = { state, show: vi.fn(), shut: vi.fn(), draw: vi.fn(), toast: vi.fn() };
  const send = vi.spyOn(ask, "ask").mockResolvedValue(undefined), placed = { ...task, memory: { placed: 4 } };
  const put = vi.spyOn(server, "act").mockResolvedValue(placed), read = vi.spyOn(flow, "refresh").mockResolvedValue(undefined);
  try {
    shortenActs.shorten("", null, api);
    expect(String(api.show.mock.calls[0]![0])).toContain("Write the short form");
    vi.stubGlobal("document", { ...document, getElementById: () => ({ value: "Keep the date" }) });
    await shortenActs["short-ask"]("", null, api);
    const you = send.mock.calls[0]![1], turn = { you, say: "Monday.", n: 4 };
    expect(you).toContain("This must stay: Keep the date. Do not use tools.");
    const options = { task, busy: false, fail: null, readOnly: false, shortLeft: null };
    expect(String(takesPlace(turn, true, options))).toContain("Use it");
    shortenActs["short-leave"]("4", null, api);
    expect(api.draw).toHaveBeenCalledWith({ shortLeft: 4 });
    expect(takesPlace(turn, true, { ...options, shortLeft: 4 })).toBe("");
    expect(put).not.toHaveBeenCalled();
    await shortenActs["short-use"]("4", null, api);
    expect(put).toHaveBeenCalledExactlyOnceWith(task, "shorten", { message: 4 });
    expect(api.draw).toHaveBeenCalledWith({ chat: { ...state.chat, task: placed }, fresh: false });
    expect(read).toHaveBeenCalledOnce();
    const lost = { ...placed, memory: { placed: 4, answersLeftOut: [{ message: 5, count: 2, shortForm: true }] } };
    const old = String(takesPlace(turn, false, { ...options, task: lost }));
    expect(old).toContain("This took the place of the AI's work above.");
    expect(old).not.toContain("Use it");
  } finally { send.mockRestore(); put.mockRestore(); read.mockRestore(); }
});

test("a short form that left the memory can still be read from the chat", async () => {
  const { apiNativeRequest } = await import("../../../src/console/assets/api.js");
  const { memoryActs, shortened } = await import("../../../src/console/assets/chat/memory.js");
  const summaryEventId = "form-1", task = { taskId: "local-chat", memory: { shortened: [{ message: 3, summaryEventId }],
    answersLeftOut: [{ message: 5, count: 2, shortForm: true }] } };
  expect(String(shortened(task, { n: 3 }))).toContain("Read the short form");
  const show = vi.fn();
  vi.mocked(apiNativeRequest).mockResolvedValueOnce({ words: "Use <blue>." });
  await memoryActs["short-form"](summaryEventId, null, { show, state: { chat: { task } } });
  const page = String(show.mock.calls[0]![0]);
  expect(page).toContain("Use &lt;blue&gt;.");
  expect(page).toContain("It took the place of the older part.");
});

test("reading a terminal chat shows its own count without asking for the memory of a browser chat", async () => {
  const { read } = await import("../../../src/console/assets/chat/server.js");
  const { apiNativeRequest } = await import("../../../src/console/assets/api.js");
  const { memoryActs, shortened } = await import("../../../src/console/assets/chat/memory.js");
  const { longLine } = await import("../../../src/console/assets/chat/near.js");
  const number = "11111111-2222-4333-8444-555555555555", chat = { number, messages: 4, state: "open", ai: { provider: "ollama" } };
  const request = vi.mocked(apiNativeRequest).mockClear();
  request.mockResolvedValueOnce({ chat, events: [], droppedEvents: 0 });
  expect((await read(number)).task).not.toHaveProperty("memory");
  request.mockResolvedValueOnce({ chat, events: [], droppedEvents: 0, memory: { answersLeftOut: [{ message: 3, count: 1 }] } });
  const opened = await read(number), words = "The AI no longer sees 1 earlier answer.";
  expect(String(longLine(opened.task, { n: 3 }))).toContain(words);
  expect(shortened(opened.task, { n: 3 })).toBeFalsy();
  const show = vi.fn();
  await memoryActs.memory("", { closest: () => true }, { state: { open: number, chat: opened }, show });
  expect(String(show.mock.calls[0]![0])).toContain(words);
  expect(request).toHaveBeenCalledTimes(2);
});

test.each([false, true])("one notice stays under the right question when the retry gives an answer (%s)", async replied => {
  const { talk } = await import("../../../src/console/assets/chat/talk.js");
  const { turnsOf } = await import("../../../src/console/assets/chat/turns.js");
  const task = { taskId: "local-id", state: "idle", provider: "ollama", model: "desk", tools: "none", turnEndReason: replied ? "complete" : "error",
    memory: { shortened: [], long: [], answersLeftOut: [{ message: 3, count: 2 }] } };
  const turns = turnsOf([{ kind: "user", message: 2, text: "Earlier question" }, { kind: "assistant", text: "Earlier reply." },
    { kind: "user", message: 3, text: "Another question " + "with notes ".repeat(150) },
    { kind: "user", attachment: { mimeType: "application/pdf", byteLength: 4096 } },
    ...(replied ? [{ kind: "assistant", text: "All set." }] : [])], task);
  const page = String(talk({ turns, task, used: [{ kind: "language" }], writer: task, busy: false }));
  expect(page).toContain("Show all of it");
  expect(page).toContain("A PDF, 4 KB");
  if (replied) expect(page).toContain("Used: your language");
  expect(page.match(/The AI no longer sees 2 earlier answers\./g)).toHaveLength(1);
  expect(page.indexOf("The AI no longer sees")).toBeGreaterThan(page.indexOf(replied ? "All set." : "Another question"));
});

test("the memory notice stays when the page has already shown a limit for the day or chat", async () => {
  const { longLine, nearLine, tellOnce } = await import("../../../src/console/assets/chat/near.js");
  const seen = new Map<string, string>();
  vi.stubGlobal("localStorage", { getItem: (key: string) => seen.get(key), setItem: (key: string, value: string) => seen.set(key, value) });
  const memory = { shortened: [{ message: 3 }], long: [{ message: 3, steps: 12 }], answersLeftOut: [{ message: 3, count: 1 }] };
  for (const what of ["requests", "tokens", "dollars", "actions", "month", "chat"]) {
    const task = { taskId: "local", near: { what, percent: 90 }, memory };
    expect(String(nearLine(tellOnce(task)))).toContain("90 percent");
    expect(tellOnce(task)).toBeNull();
    const notice = String(longLine(task, { n: 3 }));
    expect(notice).toContain("The AI no longer sees 1 earlier answer.");
    expect(notice).toContain("AMC shortened its memory once.");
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
