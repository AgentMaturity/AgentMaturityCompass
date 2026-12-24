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
  _ttyWrite?: (text: string | undefined, key: Key) => void;
  _insertString: (text: string) => void;
  _moveCursor: (by: number) => void;
  _refreshLine: () => void;
}

const PASTE_ON = "\x1b[?2004h", PASTE_OFF = "\x1b[?2004l";
/** Shift+Enter, as terminals send it that tell it from Enter. */
const SHIFT_ENTER = "\x1b[13;2u";
const SHOWN_LINES = 10, SHOWN_LETTERS = 1000;
const CONTROLS = new RegExp(`\\x1b\\[[0-?]*[ -/]*[@-~]|${TERMINAL_CONTROLS.source}`, "g");

export interface SentLine {
  /** What the person typed. A mark stands where pasted text goes, so pasted text is never a command and attaches no file. */
  readonly typed: string;
  /** Puts the pasted text in place of the marks. */
  readonly whole: (text: string) => string;
}
export interface ChatBox {
  readonly read: (line: string) => SentLine;
  /** Puts other words into the box. */
  readonly fill: (words: string) => void;
  /** Writes something above the box and draws the box again below it. */
  readonly above: (write: () => void) => void;
  /** Tells the terminal again to say what is pasted; an approval switches that off. */
  readonly listen: () => void;
  readonly close: () => void;
}

export interface ChatBoxOptions {
  readonly terminal: Interface;
  readonly output: { write(text: string): unknown };
  /** Lets every key through at once again. */
  readonly setRaw: () => void;
  /** The person writes a message now, so these keys count. A question of AMC gets every key as it is. */
  readonly writing: () => boolean;
  /** Earlier questions, newest first; asked once, when the person goes back beyond the words of this chat. */
  readonly earlier: () => readonly string[];
  /** Lets the person choose one of these questions. The signal ends it. */
  readonly search: (questions: readonly string[], signal: AbortSignal) => Promise<string | null>;
  readonly say: (line: string) => void;
}

/** A message of several lines, pasting, and the way back to earlier questions, in the line editor that the chat has. */
export function createChatBox({ terminal, output, setRaw, writing, earlier, search, say }: ChatBoxOptions): ChatBox {
  const editor = terminal as unknown as Editor;
  // A terminal that cannot move its cursor (TERM=dumb) cannot draw several lines either.
  const base = process.env.TERM === "dumb" ? undefined : editor._ttyWrite?.bind(terminal);
  let paste: string | null = null, lastKey = 0, folded = 0, asked = false, searching: AbortController | null = null;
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
  const fill = (words: string) => {
    if (base === undefined) return;
    editor.line = fold(words); editor.cursor = editor.line.length; editor._refreshLine();
  };
  const above = (write: () => void) => {
    if (base === undefined) { write(); return; }
    const { rows } = terminal.getCursorPos();
    output.write(`${rows > 0 ? `\x1b[${rows}A` : ""}\r\x1b[J`);
    write();
    editor.prevRows = 0; editor._refreshLine();
  };

  const insertPasted = (raw: string) => {
    let left = 0;
    const text = raw.replace(/\r\n?/g, "\n").replace(CONTROLS, () => { left += 1; return ""; });
    if (left > 0) above(() => { say(`${left} control sign${left === 1 ? " was" : "s were"} left out of the pasted text.`); });
    const shown = fold(text);
    // Short text without a sign that could start a command or attach a file is like typed text.
    // The names count by themselves as well, for the person may change the pasted text before sending it.
    if (shown === text && (text.includes("@") || /^\s*[/?]/.test(text))) pasted.push(...[text, ...text.match(/@\S+/g) ?? []].map(part => ({ shown: part, text: part, folded: false })));
    editor._insertString(shown);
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
  const find = async () => {
    const wanted = new AbortController();
    searching = wanted;
    try {
      load();
      const questions = editor.history?.map(unfold) ?? [];
      if (questions.length === 0) { above(() => { say("There are no earlier questions yet."); }); return; }
      const { rows } = terminal.getCursorPos();
      output.write(`${rows > 0 ? `\x1b[${rows}A` : ""}\r\x1b[J`);
      terminal.pause();
      const taken = await search(questions, wanted.signal);
      // The list switched the keys of the terminal back; without this the next Enter is lost.
      setRaw(); terminal.resume();
      editor.prevRows = 0;
      if (taken === null) editor._refreshLine(); else fill(taken);
    } finally { searching = null; }
  };

  if (base !== undefined) {
    editor._ttyWrite = (text, key) => {
      const before = lastKey;
      lastKey = Date.now();
      if (searching !== null) { if (key.name === "escape") searching.abort(); return; }
      if (!writing()) { paste = null; base(text, key); return; }
      if (paste !== null) {
        // The end of a paste can get lost. Then Ctrl+C is the person's key again, not a pasted sign.
        if (key.name === "paste-end" || (key.ctrl === true && key.name === "c" && lastKey - before > 1000)) { const all = paste; paste = null; insertPasted(all); }
        else paste += key.sequence ?? text ?? "";
        return;
      }
      if (key.name === "paste-start") { paste = ""; return; }
      if (key.name === "enter" || (key.name === "return" && key.meta === true) || key.sequence === SHIFT_ENTER) { editor._insertString("\n"); return; }
      if (key.name === "return" && editor.line.slice(0, editor.cursor).endsWith("\\")) { base("", { name: "backspace" }); editor._insertString("\n"); return; }
      if (key.ctrl === true && key.name === "c" && editor.line !== "") { fill(""); return; }
      if (key.ctrl === true && key.name === "r") { void find(); return; }
      if (key.name === "up" && moveRow(false)) return;
      if (key.name === "down" && moveRow(true)) return;
      if (key.name === "up" && (editor.historyIndex ?? 0) >= (editor.history?.length ?? 0) - 1) load();
      base(text, key);
    };
  }
  const listen = () => { if (base !== undefined) output.write(PASTE_ON); };
  // Also after a signal, or the shell behind the chat would get the codes of a paste.
  const off = () => { if (base !== undefined) output.write(PASTE_OFF); };
  const stopped = () => { off(); process.kill(process.pid, "SIGTERM"); };
  process.once("exit", off); process.once("SIGTERM", stopped);
  listen();
  return {
    fill, above, listen,
    read: line => {
      const kept = pasted.filter(one => line.includes(one.shown));
      const typed = kept.reduce((words, one, at) => words.replace(one.shown, () => `\uE000${at}\uE001`), line);
      pasted = pasted.filter(one => one.folded); // Up brings a folded one back later
      return { typed, whole: text => text.replace(/\uE000(\d+)\uE001/g, (mark, at: string) => kept[Number(at)]?.text ?? mark) };
    },
    close: () => { process.removeListener("exit", off); process.removeListener("SIGTERM", stopped); off(); }
  };
}
