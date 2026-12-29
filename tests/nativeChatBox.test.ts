/** The message box of the terminal chat, on Node's real line editor: every key arrives as a terminal sends it. */
import { createInterface, type Interface } from "node:readline";
import { PassThrough } from "node:stream";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { createChatBox, type ChatBox } from "../src/setup/nativeChatBox.js";
import type { EditedWords } from "../src/setup/nativeChatEditor.js";
import { FIRST_KEYS } from "../src/setup/nativeChatKeys.js";

const open: { readonly terminal: Interface; readonly box: ChatBox }[] = [];
beforeEach(() => { vi.stubEnv("TERM", "xterm-256color"); });
afterEach(() => { vi.unstubAllEnvs(); for (const { terminal, box } of open.splice(0)) { box.close(); terminal.close(); } });

function chat(more: { readonly offers?: () => { name: string; words: string }[]; readonly rows?: number; readonly earlier?: () => string[]; readonly writing?: () => "message" | "between" | null; readonly waiting?: string[]; readonly kept?: () => (() => void) | null; readonly withoutKeys?: boolean; readonly edit?: (words: string) => EditedWords; /** What Tab puts in place of these words. */ readonly tab?: Record<string, string>; readonly search?: (questions: readonly string[], signal: AbortSignal) => Promise<string | null> } = {}) {
  const input = new PassThrough(), output = new PassThrough(), said: string[] = [];
  let raw = 0;
  if (more.rows !== undefined) Object.assign(output, { rows: more.rows });
  let shown = "";
  output.on("data", (part: Buffer) => { shown += part.toString("utf8"); });
  const tab = (words: string) => more.tab?.[words] ?? words;
  const terminal = createInterface({ input, output, terminal: true, escapeCodeTimeout: 20, completer: (words: string): [string[], string] => [[tab(words)], words] });
  if (more.withoutKeys === true) Object.assign(terminal, { _ttyWrite: undefined });
  const box = createChatBox({ terminal, keys: () => FIRST_KEYS, output, writing: more.writing ?? (() => "message"),
    shown: on => { said.push(on ? "held" : "free"); }, kept: more.kept ?? (() => null), takeBack: () => more.waiting?.pop(), stop: () => { said.push("stop"); }, earlier: more.earlier ?? (() => []),
    search: (questions, signal) => { input.resume(); /* as the list does */ return more.search === undefined ? Promise.resolve(null) : more.search(questions, signal); }, setRaw: on => { if (on) raw += 1; },
    edit: words => { input.resume(); return Promise.resolve(more.edit === undefined ? { text: null } : more.edit(words)); }, completes: words => tab(words) !== words, offers: more.offers ?? (() => []),
    picture: text => text === "/pictures/cat.png" ? { path: text, name: "cat.png" } : null, clipboard: () => "There is no picture in the clipboard.",
    thoughts: () => { said.push("thoughts"); }, steps: () => { said.push("steps"); }, nextWay: () => { said.push("next way"); }, say: line => { said.push(line); } });
  open.push({ terminal, box });
  const sent: string[] = [];
  if (more.writing?.() === "between") terminal.on("line", line => { sent.push(line); });
  const ask = (): void => { if (more.writing?.() === "between") return; terminal.question("you> ", line => { sent.push(line); ask(); }); };
  ask();
  const type = async (...keys: string[]) => { for (const key of keys) { input.write(key); await new Promise(resolve => { setTimeout(resolve, 2); }); } };
  const whole = () => sent.map(line => { const { typed, whole: put } = box.read(line); return put(typed); });
  return { type, sent, whole, said, box, raw: () => raw, terminal, shown: () => shown };
}
const paste = (text: string) => `\u001b[200~${text}\u001b[201~`;
const rows = (count: number) => Array.from({ length: count }, (_, at) => `row ${at + 1}`).join("\n");

test.each([["Ctrl+J", "\n"], ["Alt+Enter", "\u001b\r"], ["Shift+Enter", "\u001b[13;2u"], ["\\ and Enter", "\\\r"]])(
  "%s makes a new line, and Enter sends all of it as one message", async (_, key) => {
    const { type, sent } = chat();
    await type("one", ...(key === "\\\r" ? ["\\", "\r"] : [key]), "two", "\r");
    expect(sent).toEqual(["one\ntwo"]);
  });

test("a pasted text is one message, with every line and without control signs", async () => {
  const { type, sent, said } = chat();
  await type(paste("one\r\ntwo\rthree\u001b[31m\u0007"), " end", "\r");
  expect(sent).toEqual(["one\ntwo\nthree end"]);
  expect(said).toEqual(["2 control signs were left out of the pasted text."]);
});

test("a long pasted text stands as one short line, goes along whole, and comes back with the up arrow", async () => {
  const { type, sent, box } = chat();
  await type("Read ", paste(rows(48)), " please", "\r");
  expect(sent).toEqual(["Read [pasted text 1, 48 lines] please"]);
  const first = box.read(sent[0]!);
  expect(first.whole(first.typed)).toBe(`Read ${rows(48)} please`);
  await type("\u001b[A", "\r");
  const again = box.read(sent[1]!);
  expect(again.whole(again.typed)).toBe(`Read ${rows(48)} please`);
  await type(paste("x".repeat(1200)), "\r");
  expect(sent[2]).toBe("[pasted text 2, 1 line]");
});

test("what is pasted is never a command and names no file, and the same words typed are", async () => {
  const { type, sent, box } = chat();
  await type(paste("/exit"), "\r");
  const pasted = box.read(sent[0]!);
  expect(pasted.typed).not.toContain("/exit");
  expect(pasted.whole(pasted.typed)).toBe("/exit");
  await type("see ", paste("mail @notes.txt"), "\r");
  const named = box.read(sent[1]!);
  expect(named.typed).not.toContain("@");
  expect(named.whole(named.typed)).toBe("see mail @notes.txt");
  await type(paste("mail @notes.txt now"), "\u007f", "\r"); // changed after it was pasted
  const changed = box.read(sent[2]!);
  expect(changed.typed).not.toContain("@");
  expect(changed.whole(changed.typed)).toBe("mail @notes.txt no");
  await type("/exit", "\r");
  expect(box.read(sent[3]!).typed).toBe("/exit");
});

test("Ctrl+C empties a box with words in it, and on an empty one it goes to the chat", async () => {
  const { type, terminal, sent } = chat();
  let left = 0;
  terminal.on("SIGINT", () => { left += 1; });
  await type("wrong words", "\u0003");
  expect(left).toBe(0);
  await type("right", "\r", "\u0003");
  expect(sent).toEqual(["right"]);
  expect(left).toBe(1);
});

test("the arrows move between the lines of a message, and beyond them to earlier questions, loaded once", async () => {
  let loads = 0;
  const { type, sent } = chat({ earlier: () => { loads += 1; return ["of today", "of yesterday"]; } });
  await type("of today", "\r");
  await type("ab", "\n", "cd", "\u001b[A", "X", "\u001b[B", "Y", "\r");
  expect(sent[1]).toBe("abX\ncdY");
  expect(loads).toBe(0);
  await type("\u001b[A", "\u001b[A", "\u001b[A", "\u001b[A", "\r");
  expect(sent[2]).toBe("of yesterday");
  expect(loads).toBe(1);
});

test("Ctrl+R shows every earlier question with its whole text, and the chosen one comes into the box", async () => {
  const lists: (readonly string[])[] = [];
  const { type, sent, raw } = chat({ earlier: () => ["of yesterday", rows(12)], search: async questions => { lists.push(questions); return questions[2]!; } });
  await type("of today", "\r", "a", "\u0012");
  expect(lists).toEqual([["of today", "of yesterday", rows(12)]]);
  await type("\r");
  expect(sent[1]).toBe("[pasted text 1, 12 lines]");
  expect(raw()).toBe(1);
});

test("Esc leaves the search with the box as it was, and no key of the search comes into it", async () => {
  const { type, sent } = chat({ earlier: () => ["one"], search: (_, signal) => new Promise(resolve => { signal.addEventListener("abort", () => { resolve(null); }); }) });
  await type("ab", "\u0012", "xyz", "\u001b");
  await new Promise(resolve => { setTimeout(resolve, 60); });
  await type("c", "\r");
  expect(sent).toEqual(["abc"]);
  const empty = chat();
  await empty.type("\u0012", "\r");
  expect(empty.said).toEqual(["There are no earlier questions yet."]);
});

test("earlier questions bring no control signs of the record to the screen", async () => {
  const { type, sent, shown } = chat({ earlier: () => ["red \u001b[31mwords\u0007"] });
  await type("\u001b[A", "\r");
  expect(sent).toEqual(["red words"]);
  expect(shown()).not.toContain("\u001b[31m");
});

test("while AMC asks something, the keys do what they did before the box", async () => {
  const { type, sent } = chat({ writing: () => null });
  await type(paste("y"), "\n");
  expect(sent).toEqual(["y"]);
});

test("a line editor without that method is left alone, and the codes for pasting go off at the end", async () => {
  const plain = chat({ withoutKeys: true });
  expect(plain.shown()).not.toContain("\u001b[?2004h");
  vi.stubEnv("TERM", "dumb");
  expect(chat().shown()).not.toContain("\u001b[?2004h");
  vi.stubEnv("TERM", "xterm-256color");
  const { box, shown, type } = chat();
  await type("a");
  expect(shown()).toContain("\u001b[?2004h");
  box.close();
  await type("b");
  expect(shown()).toContain("\u001b[?2004l");
});

test("a signal that ends the chat switches the codes for pasting off first", () => {
  const kill = vi.spyOn(process, "kill").mockReturnValue(true);
  const before = process.listeners("SIGTERM");
  try {
    const { shown } = chat();
    (process.listeners("SIGTERM").find(one => !before.includes(one)) as () => void)();
    expect(shown().endsWith("\u001b[?2004l")).toBe(true);
    expect(kill).toHaveBeenCalledWith(process.pid, "SIGTERM");
  } finally { kill.mockRestore(); }
});

const between = (more: Parameters<typeof chat>[0] = {}) => chat({ ...more, writing: () => "between" });

test("while the AI works, the box stands on the screen only as long as it holds words", async () => {
  const { type, sent, said, shown } = between();
  await type("\r", "\t", "a");
  expect(said).toEqual(["held"]);
  expect(shown()).toContain("you> a");
  await type("b", "\u007f", "\u007f");
  expect(said).toEqual(["held", "free"]);
  expect(shown().endsWith("\r\u001b[J")).toBe(true);
  await type(paste("one\rtwo"), "\r");
  expect(sent).toEqual(["one\ntwo"]);
  expect(said).toEqual(["held", "free", "held", "free"]);
  await type("wrong", "\u0003", "\u0012", "right", "\r");
  expect(sent).toEqual(["one\ntwo", "right"]);
});

test("Tab lets a message wait, and completes a command or a file name as always", async () => {
  const { type, terminal, box, sent } = between({ tab: { "/x": "/xray" } });
  const waits: boolean[] = [];
  terminal.on("line", line => { waits.push(box.read(line).wait); });
  await type("later", "\t", "now", "\r", "/x", "\t", "\r");
  expect(sent.slice(0, 2)).toEqual(["later", "now"]);
  expect(sent[2]).toBe("/xray");
  expect(waits).toEqual([true, false, false]);
});

test("Up in an empty box takes the last waiting message back, and Esc stops the work", async () => {
  const { type, sent, said } = between({ waiting: ["first", "second"] });
  await type("\u001b[A", "!", "\r");
  expect(sent).toEqual(["second!"]);
  await type("ab", "\u001b");
  await new Promise(resolve => { setTimeout(resolve, 60); });
  expect(said.at(-1)).toBe("stop");
  await type("c", "\r");
  expect(sent.at(-1)).toBe("abc");
});

test("AMC speaks above the box, and a question of AMC gets an empty line and then gives the words back", async () => {
  let state: "between" | null = "between";
  const { type, box, shown, terminal, said } = chat({ writing: () => state });
  await type("half a");
  const before = shown().length;
  box.above(() => { said.push("above"); });
  expect(said.at(-1)).toBe("above");
  expect(shown().slice(before)).toMatch(/^\r\u001b\[J.*you> half a/s);
  const restore = box.stash();
  expect(terminal.line).toBe("");
  state = null; await type("y"); state = "between";
  expect(terminal.line).toBe("y");
  terminal.write(null, { ctrl: true, name: "u" });
  restore();
  expect(terminal.line).toBe("half a");
  expect(box.open(["back 1", "back 2"])).toBe(true);
  expect(terminal.line).toBe("back 1\nback 2\nhalf a");
});

test("a question of AMC waits until the person stops typing, and not at all when nobody types", async () => {
  let state: "between" | "message" = "between";
  const { type, box, said, terminal } = chat({ writing: () => state });
  let came = false;
  await box.paused();
  await type("please also upd");
  const waits = box.paused().then(() => { came = true; });
  await type("ate the", " docs");
  await new Promise(go => { setTimeout(go, 1200); });
  expect(came).toBe(false);
  expect(said.filter(line => line.startsWith("AMC has a question."))).toHaveLength(1);
  await waits;
  expect(terminal.line).toBe("please also update the docs");
  const stopped = new AbortController(), ended = box.paused(stopped.signal);
  await type("!"); stopped.abort(); await ended;
  await type("?"); state = "message"; await box.paused();
});

test("what is pasted counts as pasted again when it comes back into the box", async () => {
  const { type, sent, box } = between();
  await type(paste("/exit"), "\r");
  const read = box.read(sent[0]!);
  expect(box.read("/exit").typed).toBe("/exit");
  expect(box.read(read.back()).typed).not.toContain("/exit");
});

test("new text comes out above the box when no key was pressed for five seconds", async () => {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date"] });
  try {
    let written = 0;
    const { type } = between({ kept: () => () => { written += 1; } });
    await type("a");
    vi.advanceTimersByTime(4000);
    expect(written).toBe(0);
    vi.advanceTimersByTime(2000);
    expect(written).toBeGreaterThan(0);
  } finally { vi.useRealTimers(); }
});

test("Ctrl+G hands the words to the editor, and what comes back counts as typed", async () => {
  const given: string[] = [], back = [{ text: `${rows(20)} @notes.txt` }, { text: null, problem: "The editor ended with a fault. Your words are still here." }, { text: "/help\u0007" }];
  const { type, sent, said, box, raw } = chat({ edit: words => { given.push(words); return back.shift()!; } });
  await type("one", "\u0007", "\r");
  expect(sent).toEqual(["[your text 1, 20 lines]"]);
  expect(box.read(sent[0]!).typed).toBe(`${rows(20)} @notes.txt`);
  await type("\u001b[A", "\u0007", " more", "\r"); // a fault leaves the words
  expect(sent[1]).toBe("[your text 1, 20 lines] more");
  expect(said).toEqual(["The editor ended with a fault. Your words are still here."]);
  await type("x", "\u0007", "\r");
  expect(sent[2]).toBe("/help");
  expect(given).toEqual(["one", `${rows(20)} @notes.txt`, "x"]);
  expect(raw()).toBe(3);
});

test("what was pasted stays pasted when the person goes on in the editor", async () => {
  const { type, sent, box } = chat({ edit: words => ({ text: `${words}\n@mine.txt\n${rows(9)}` }) });
  await type(paste(`/exit\n${rows(12)}\n@theirs.txt`), "\u0007", "\r");
  const { typed, whole } = box.read(sent[0]!);
  expect(typed).toContain("@mine.txt");
  expect(typed).not.toContain("@theirs.txt");
  expect(typed.startsWith("/exit")).toBe(false);
  expect(whole(typed)).toBe(`/exit\n${rows(12)}\n@theirs.txt\n@mine.txt\n${rows(9)}`);
});

test("a dropped picture stands in the box by its name and goes along; without its name it stays here", async () => {
  const { type, sent, box } = chat();
  await type("What is ", paste("/pictures/cat.png"), "?", "\r");
  expect(sent[0]).toBe("What is [picture 1: cat.png] ?");
  expect(box.read(sent[0]!)).toMatchObject({ typed: sent[0], pictures: ["/pictures/cat.png"] });
  await type(paste("/pictures/cat.png"), "\u007f", "\u007f", "\r");
  expect(box.read(sent[1]!).pictures).toEqual([]);
});

test("while the AI works the editor waits, and Tab completes a name or lets the message wait", async () => {
  const { type, sent, said } = chat({ writing: () => "between", tab: { "see @no": "see @notes.txt", "@no": "@notes.txt" } });
  await type("\u0007", "see @no", "\t");
  expect(sent).toEqual([]);
  await type("\t", "@no\t", "\r"); // the last keys arrive at once, as on a busy computer
  expect(sent).toEqual(["see @notes.txt", "@notes.txt"]);
  expect(said).toContain("The editor opens when the answer is there.");
});

const offers = () => [{ name: "/help", words: "Show commands" }, { name: "/hello", words: "Say hello" }, { name: "/new", words: "Start fresh" }];

test("letters narrow the command list and arrows and Tab take one name", async () => {
  const { type, terminal, shown, sent } = chat({ offers });
  await type("/");
  expect(shown()).toContain("Start fresh");
  const start = shown().length;
  await type("h");
  expect(shown().slice(start)).toContain("Show commands");
  expect(shown().slice(start)).not.toContain("Start fresh");
  await type("\x1b[B", "\x1b[B");
  expect(terminal.line).toBe("/hello");
  await type("\x1b[A", "\t");
  expect(terminal.line).toBe("/help ");
  await type("files", "\r");
  expect(sent).toEqual(["/help files"]);
});

test("Escape closes the command list and Enter sends the letters as typed", async () => {
  const { type, terminal, shown, sent } = chat({ offers });
  await type("/", "h");
  expect(shown()).toContain("Show commands");
  terminal.write(null, { name: "escape", meta: true, ctrl: false, shift: false });
  const start = shown().length;
  await type("e");
  expect(shown().slice(start)).not.toContain("Show commands");
  await type("\r");
  expect(sent).toEqual(["/he"]);
});

test("Ctrl+C clears a typed command and the next question stands alone", async () => {
  const { type, sent } = chat({ offers });
  await type("/", "h", "\x03", "Hi", "\r");
  expect(sent).toEqual(["Hi"]);
});

test.each(["earlier", "pasted", "short"])("a command list stays out of the way for %s input", async kind => {
  const { type, shown } = chat({ offers, earlier: () => ["/h"], rows: kind === "short" ? 3 : 24 });
  await type(kind === "earlier" ? "\x1b[A" : kind === "pasted" ? paste("/h") : "/h");
  expect(shown()).not.toContain("Show commands");
});

test("printing above the input keeps the selected command", async () => {
  const { type, box, shown, said, sent } = chat({ offers });
  await type("/", "h", "\x1b[B", "\x1b[B");
  const start = shown().length;
  box.above(() => { said.push("Answer finished."); });
  expect(shown().slice(start)).toContain("Say hello");
  await type("\r");
  expect(sent).toEqual(["/hello"]);
});

test("the list shows /exit first and offers /quit when its own letters are typed", async () => {
  const { commandRows } = await import("../src/setup/nativeChatMenu.js");
  const { exit } = await import("../src/setup/chat-commands/exit.js");
  const { type, terminal, shown } = chat({ offers: () => [...commandRows([exit])] });
  await type("/");
  expect(shown()).toContain("/exit");
  expect(shown()).not.toContain("/quit");
  const start = shown().length;
  await type("q");
  expect(shown().slice(start)).toContain("/quit");
  await type("\t");
  expect(terminal.line).toBe("/quit ");
});
