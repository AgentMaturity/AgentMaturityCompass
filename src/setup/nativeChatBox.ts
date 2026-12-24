import type { Interface } from "node:readline";
import { TERMINAL_CONTROLS } from "../utils/terminalEscape.js";

interface Key { readonly name?: string; readonly sequence?: string; readonly ctrl?: boolean; readonly meta?: boolean }

/**
 * Node's line editor reads its keys in one method. Node's own REPL replaces the same one. When a version of Node lacks it,
 * the box does nothing, and a person types single lines as before.
 */
interface Editor {
  line: string;
  cursor: number;
  prevRows?: number;
  history?: string[];
  historyIndex?: number;
  _ttyWrite?: (text: string | undefined, key?: Key) => void;
  _insertString: (text: string) => void;
  _moveCursor: (by: number) => void;
  _refreshLine: () => void;
}

const PASTE_ON = "\x1b[?2004h", PASTE_OFF = "\x1b[?2004l";
/** Shift+Enter, as terminals send it that tell it from Enter. */
const SHIFT_ENTER = "\x1b[13;2u";
/** New text of the AI waits this long after the last key. */
const PAUSE_MS = 5000;
const SHOWN_LINES = 10, SHOWN_LETTERS = 1000;
const CONTROLS = new RegExp(`\\x1b\\[[0-?]*[ -/]*[@-~]|${TERMINAL_CONTROLS.source}`, "g");

export interface SentLine {
  /** What the person typed. A mark stands where pasted text goes, so pasted text is never a command and attaches no file. */
  readonly typed: string;
  /** Puts the pasted text in place of the marks. */
  readonly whole: (text: string) => string;
  /** The words as they stood in the box. What was pasted counts as pasted again. */
  readonly back: () => string;
  /** The person pressed Tab: the message waits until the answer is there. */
  readonly wait: boolean;
}
export interface ChatBox {
  readonly read: (line: string) => SentLine;
  /** The chat has just asked for the next message. What the person typed before stays in the box, and these words come to it. False when the terminal cannot show them. */
  readonly open: (words: readonly string[]) => boolean;
  /** Empties the box for a question of AMC. What comes back puts the words into the box again. */
  readonly stash: () => () => void;
  /** Writes something above the box and draws the box again below it. */
  readonly above: (write: () => void) => void;
  /** Gives every key to a list until the person has chosen; Esc ends the signal. Null when this terminal shows no such list. */
  readonly choose: <T>(ask: (signal: AbortSignal) => Promise<T>) => Promise<T> | null;
  /** Tells the terminal again to say what is pasted; an approval switches that off. */
  readonly listen: () => void;
  readonly close: () => void;
}

export interface ChatBoxOptions {
  readonly terminal: Interface;
  readonly output: { write(text: string): unknown };
  /** Lets every key through at once again. */
  readonly setRaw: () => void;
  /**
   * "message": the chat asks for a message. "between": the AI works, and the person may type all the same; then the box
   * stands on the screen as long as it holds words. Null: a question of AMC gets every key as it is.
   */
  readonly writing: () => "message" | "between" | null;
  /** The box came onto the screen while the AI works, or left it. */
  readonly shown: (on: boolean) => void;
  /** Writes the text that was kept back, or null when there is none. */
  readonly kept: () => (() => void) | null;
  /** The last waiting message, for the box. */
  readonly takeBack: () => string | undefined;
  /** Esc while the AI works. */
  readonly stop: () => void;
  /** Earlier questions, newest first; asked once, when the person goes back beyond the words of this chat. */
  readonly earlier: () => readonly string[];
  /** Lets the person choose one of these questions. The signal ends it. */
  readonly search: (questions: readonly string[], signal: AbortSignal) => Promise<string | null>;
  readonly say: (line: string) => void;
}

/** A message of several lines, pasting, and the way back to earlier questions, in the line editor that the chat has. */
export function createChatBox({ terminal, output, setRaw, writing, shown, kept: keptBack, takeBack, stop, earlier, search, say }: ChatBoxOptions): ChatBox {
  const editor = terminal as unknown as Editor;
  // A terminal that cannot move its cursor (TERM=dumb) cannot draw several lines either.
  const base = process.env.TERM === "dumb" ? undefined : editor._ttyWrite?.bind(terminal);
  let paste: string | null = null, lastKey = 0, folded = 0, asked = false, searching: AbortController | null = null;
  // While the AI works: whether the box stands on the screen, and what shows new text when the person pauses.
  let drawn = false, waits = false, idle: NodeJS.Timeout | undefined;
  let pasted: { readonly shown: string; readonly text: string; readonly folded: boolean }[] = [];
  const fold = (text: string): string => {
    const lines = text.split("\n").length;
    if (lines <= SHOWN_LINES && text.length <= SHOWN_LETTERS) return text;
    const known = pasted.find(one => one.folded && one.text === text);
    if (known !== undefined) return known.shown;
    const shown = `[pasted text ${folded += 1}, ${lines} line${lines === 1 ? "" : "s"}]`;
    pasted.push({ shown, text, folded: true });
    return shown;
  };
  const unfold = (line: string): string => pasted.reduce((words, one) => one.folded ? words.replace(one.shown, () => one.text) : words, line);
  const set = (words: string) => { editor.line = words; editor.cursor = words.length; editor._refreshLine(); };
  const fill = (words: string) => { set(fold(words)); };
  const erase = () => {
    const { rows } = terminal.getCursorPos();
    output.write(`${rows > 0 ? `\x1b[${rows}A` : ""}\r\x1b[J`);
    editor.prevRows = 0;
  };
  const onScreen = () => writing() === "message" || (drawn && editor.line !== "");
  const above = (write: () => void) => {
    if (base === undefined || !onScreen()) { write(); return; }
    erase();
    write();
    editor._refreshLine();
  };
  /** Makes a line of its own for the box, below what the AI wrote so far. */
  const draw = () => {
    if (drawn) return;
    shown(true); drawn = true; editor.prevRows = 0;
    idle = setInterval(() => { const write = Date.now() - lastKey < PAUSE_MS ? null : keptBack(); if (write !== null) above(write); }, 1000);
    idle.unref();
  };
  const leave = () => { if (drawn) { drawn = false; clearInterval(idle); shown(false); } };
  const put = (text: string) => { if (writing() === "between" && !drawn) { draw(); set(text); } else editor._insertString(text); };

  const insertPasted = (raw: string) => {
    let left = 0;
    const text = raw.replace(/\r\n?/g, "\n").replace(CONTROLS, () => { left += 1; return ""; });
    if (left > 0) above(() => { say(`${left} control sign${left === 1 ? " was" : "s were"} left out of the pasted text.`); });
    const shown = fold(text);
    // Short text without a sign that could start a command or attach a file is like typed text.
    // The names count by themselves as well, for the person may change the pasted text before sending it.
    if (shown === text && (text.includes("@") || /^\s*[/?]/.test(text))) pasted.push(...[text, ...text.match(/@\S+/g) ?? []].map(part => ({ shown: part, text: part, folded: false })));
    put(shown);
  };
  /** Up and down inside a message of several lines. False when there is no such line. */
  const moveRow = (down: boolean): boolean => {
    const { line, cursor } = editor, start = cursor === 0 ? 0 : line.lastIndexOf("\n", cursor - 1) + 1;
    if (down) {
      const next = line.indexOf("\n", cursor) + 1;
      if (next === 0) return false;
      const end = line.indexOf("\n", next);
      editor._moveCursor(Math.min(next + cursor - start, end < 0 ? line.length : end) - cursor);
    } else {
      if (start === 0) return false;
      const above = start === 1 ? 0 : line.lastIndexOf("\n", start - 2) + 1;
      editor._moveCursor(Math.min(above + cursor - start, start - 1) - cursor);
    }
    return true;
  };
  const load = () => {
    if (asked) return;
    asked = true;
    const known = new Set(editor.history?.map(unfold));
    editor.history?.push(...earlier().map(words => words.replace(CONTROLS, "")).filter(words => words !== "" && !known.has(words)).map(fold));
  };
  const choose = async <T>(ask: (signal: AbortSignal) => Promise<T>): Promise<T> => {
    const wanted = new AbortController();
    searching = wanted;
    try { terminal.pause(); return await ask(wanted.signal); }
    // The list switched the keys of the terminal back; without this the next Enter is lost.
    finally { setRaw(); terminal.resume(); editor.prevRows = 0; searching = null; }
  };
  const find = async () => {
    load();
    const questions = editor.history?.map(unfold) ?? [];
    if (questions.length === 0) { above(() => { say("There are no earlier questions yet."); }); return; }
    erase();
    const taken = await choose(signal => search(questions, signal));
    if (taken === null) editor._refreshLine(); else fill(taken);
  };

  /** A key while the AI works. True when it is done with. */
  const between = (text: string | undefined, key: Key): boolean => {
    if (key.name === "escape") { stop(); return true; }
    if (key.ctrl === true && key.name === "r") return true;
    if (editor.line !== "") {
      if (key.name !== "tab" || editor.line.startsWith("/") || /(?:^|\s)@\S*$/.test(editor.line.slice(0, editor.cursor))) return false;
      waits = true; base!("\r", { name: "return" }); waits = false;
      return true;
    }
    if (key.name === "return" || key.name === "tab") return true;
    if (key.name === "up") { const last = takeBack(); if (last !== undefined) { draw(); set(last); return true; } }
    if (text !== undefined && key.ctrl !== true && key.meta !== true && /^[^\x00-\x1f\x7f]/.test(text)) { put(text); return true; }
    if (key.name === "up" || key.name === "down" || (key.ctrl === true && /^[npy]$/.test(key.name ?? ""))) draw();
    return false;
  };

  if (base !== undefined) {
    terminal.setPrompt("you> ");
    const type = (text: string | undefined, key: Key) => {
      const before = lastKey;
      lastKey = Date.now();
      if (searching !== null) { if (key.name === "escape") searching.abort(); return; }
      if (writing() === null) { paste = null; if (key.name === "escape") stop(); base(text, key); return; }
      if (paste !== null) {
        // The end of a paste can get lost. Then Ctrl+C is the person's key again, not a pasted sign.
        if (key.name === "paste-end" || (key.ctrl === true && key.name === "c" && lastKey - before > 1000)) { const all = paste; paste = null; insertPasted(all); }
        else paste += key.sequence ?? text ?? "";
        return;
      }
      if (key.name === "paste-start") { paste = ""; return; }
      if (key.name === "enter" || (key.name === "return" && key.meta === true) || key.sequence === SHIFT_ENTER) { put("\n"); return; }
      if (key.name === "return" && editor.line.slice(0, editor.cursor).endsWith("\\")) { base("", { name: "backspace" }); editor._insertString("\n"); return; }
      if (key.ctrl === true && key.name === "c" && editor.line !== "") { if (drawn) erase(); set(""); return; }
      if (writing() === "between" && between(text, key)) return;
      if (key.ctrl === true && key.name === "r") { void find(); return; }
      if (key.name === "up" && moveRow(false)) return;
      if (key.name === "down" && moveRow(true)) return;
      if (key.name === "up" && (editor.historyIndex ?? 0) >= (editor.history?.length ?? 0) - 1) load();
      base(text, key);
    };
    editor._ttyWrite = (text, key = {}) => { // no key: Node's own `write("words")`
      type(text, key);
      if (!drawn || editor.line !== "" || writing() !== "between") return;
      // The words are gone: sent, they stay above; deleted, their line goes too.
      if (key.name !== "return" && key.name !== "tab") erase();
      leave();
    };
  }
  const listen = () => { if (base !== undefined) output.write(PASTE_ON); };
  // Also after a signal, or the shell behind the chat would get the codes of a paste.
  const off = () => { if (base !== undefined) output.write(PASTE_OFF); };
  const stopped = () => { off(); process.kill(process.pid, "SIGTERM"); };
  process.once("exit", off); process.once("SIGTERM", stopped);
  listen();
  return {
    above, listen,
    choose: ask => base === undefined ? null : choose(ask),
    open: words => {
      if (base === undefined) return words.length === 0;
      const mine = editor.line;
      leave(); editor.prevRows = 0;
      const all = [mine, ...words].filter(part => part !== "").join("\n");
      if (all !== "") set(all);
      return true;
    },
    stash: () => {
      const words = editor.line;
      if (base === undefined || writing() !== "between" || words === "") return () => {};
      if (drawn) erase();
      editor.line = ""; editor.cursor = 0; leave();
      return () => { if (writing() === "between") { draw(); set(words); } else editor.line = words; };
    },
    read: line => {
      const kept = pasted.filter(one => line.includes(one.shown));
      const typed = kept.reduce((words, one, at) => words.replace(one.shown, () => `\uE000${at}\uE001`), line);
      pasted = pasted.filter(one => one.folded); // Up brings a folded one back later
      return { typed, wait: waits, back: () => { pasted = [...new Set([...pasted, ...kept])]; return line; }, whole: text => text.replace(/\uE000(\d+)\uE001/g, (mark, at: string) => kept[Number(at)]?.text ?? mark) };
    },
    close: () => { clearInterval(idle); process.removeListener("exit", off); process.removeListener("SIGTERM", stopped); off(); }
  };
}
