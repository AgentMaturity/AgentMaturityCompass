/** The message box of the terminal chat, on Node's real line editor: every key arrives as a terminal sends it. */
import { createInterface, type Interface } from "node:readline";
import { PassThrough } from "node:stream";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { createChatBox, type ChatBox } from "../src/setup/nativeChatBox.js";

const open: { readonly terminal: Interface; readonly box: ChatBox }[] = [];
beforeEach(() => { vi.stubEnv("TERM", "xterm-256color"); });
afterEach(() => { vi.unstubAllEnvs(); for (const { terminal, box } of open.splice(0)) { box.close(); terminal.close(); } });

function chat(more: { readonly earlier?: () => string[]; readonly writing?: () => boolean; readonly withoutKeys?: boolean; readonly search?: (questions: readonly string[], signal: AbortSignal) => Promise<string | null> } = {}) {
  const input = new PassThrough(), output = new PassThrough(), said: string[] = [];
  let raw = 0;
  let shown = "";
  output.on("data", (part: Buffer) => { shown += part.toString("utf8"); });
  const terminal = createInterface({ input, output, terminal: true, escapeCodeTimeout: 20 });
  if (more.withoutKeys === true) Object.assign(terminal, { _ttyWrite: undefined });
  const box = createChatBox({ terminal, output, writing: more.writing ?? (() => true), earlier: more.earlier ?? (() => []),
    search: (questions, signal) => { input.resume(); /* as the list does */ return more.search === undefined ? Promise.resolve(null) : more.search(questions, signal); }, setRaw: () => { raw += 1; }, say: line => { said.push(line); } });
  open.push({ terminal, box });
  const sent: string[] = [];
  const ask = (): void => { terminal.question("you> ", line => { sent.push(line); ask(); }); };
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
  const { type, sent } = chat({ writing: () => false });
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
