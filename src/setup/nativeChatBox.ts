import type { Interface } from "node:readline";
import type { EditedWords } from "./nativeChatEditor.js";
import { createChatMenu, type MenuRow } from "./nativeChatMenu.js";
import { TERMINAL_CONTROLS } from "../utils/terminalEscape.js";
import { asKnown, createVimKeys, type ChatKeys, type Key } from "./nativeChatKeys.js";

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
  /** Node switches this off when several keys arrive at once, which also happens on a busy computer. */
  isCompletionEnabled?: boolean;
  _ttyWrite?: (text: string | undefined, key?: Key) => void;
  _insertString: (text: string) => void;
  _moveCursor: (by: number) => void;
  _refreshLine: () => void;
}

/** The shape of the cursor says whether letters are written or read as commands of vim. */
const CURSOR = { writes: "\x1b[6 q", reads: "\x1b[2 q", usual: "\x1b[0 q" } as const;
const PASTE_ON = "\x1b[?2004h", PASTE_OFF = "\x1b[?2004l";
/** Shift+Enter, as terminals send it that tell it from Enter. */
const SHIFT_ENTER = "\x1b[13;2u";
/** New text of the AI waits this long after the last key. */
const PAUSE_MS = 5000;
/** A question of AMC comes this long after the last key of a sentence. */
const STOPPED_MS = 1500;
const SHOWN_LINES = 10, SHOWN_LETTERS = 1000;
const CONTROLS = new RegExp(`\\x1b\\[[0-?]*[ -/]*[@-~]|${TERMINAL_CONTROLS.source}`, "g");

interface SentLine {
  /** What the person typed. A mark stands where pasted text goes, so pasted text is never a command and attaches no file. */
  readonly typed: string;
  /** Puts the pasted text in place of the marks. */
  readonly whole: (text: string) => string;
  /** The words as they stood in the box. What was pasted counts as pasted again. */
  readonly back: () => string;
  /** The pictures whose names stand in the words, as whole paths. */
  readonly pictures: readonly string[];
  /** The person pressed Tab: the message waits until the answer is there. */
  readonly wait: boolean;
}
export interface ChatBox {
  readonly read: (line: string) => SentLine;
  /** The chat has just asked for the next message. What the person typed before stays in the box, and these words come to it. False when the terminal cannot show them. */
  readonly open: (words: readonly string[]) => boolean;
  /** Empties the box for a question of AMC. What comes back puts the words into the box again. */
  readonly stash: () => () => void;
  /** Waits until the person stopped typing words for the AI, so that no half of a sentence becomes the answer to a question of AMC. At once when nobody types. */
  readonly paused: (signal?: AbortSignal) => Promise<void>;
  /** Writes something above the box and draws the box again below it. */
  readonly above: (write: () => void) => void;
  /** Gives every key to a list until the person has chosen; Esc ends the signal. Null when this terminal shows no such list. */
  readonly choose: <T>(ask: (signal: AbortSignal) => Promise<T>) => Promise<T> | null;
  /** Opens these words in the editor of the person. Gives back what stands in the box for them afterwards. */
  readonly write: (words: string) => Promise<string>;
  /** Tells the terminal again to say what is pasted; an approval switches that off. */
  readonly listen: () => void;
  readonly close: () => void;
}

export interface ChatBoxOptions {
  readonly terminal: Interface;
  readonly output: { write(text: string): unknown; readonly columns?: number; readonly rows?: number };
  /** Lets every key through at once, or gives the terminal back as other programs expect it. */
  readonly setRaw: (on: boolean) => void;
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
  /** Lets the person change these words in an editor of their own. */
  readonly edit: (words: string) => Promise<EditedWords>;
  /** The picture or PDF whose path this pasted text is, or null. */
  readonly picture: (text: string) => { readonly path: string; readonly name: string } | null;
  /** The picture in the clipboard, or a sentence that says why there is none. */
  readonly clipboard: () => { readonly path: string; readonly name: string } | string;
  /** Whether Tab has something to add behind these words. */
  readonly completes: (words: string) => boolean;
  /** What can stand behind a / here, for the list under the line. */
  readonly offers: () => readonly MenuRow[];
  readonly say: (line: string) => void;
  /** Shows or hides what the AI thinks. */
  readonly thoughts: () => void;
  /** Shows the steps of the last answer. */
  readonly steps: () => void;
  /** Shift+Tab: the next way of working. */
  readonly nextWay: () => void;
  /** The keys that the person chose, asked again for each message. */
  readonly keys: () => ChatKeys;
}

/** Words that stand in the box in short, or that count as pasted. */
interface Part {
  readonly shown: string;
  readonly text: string;
  readonly folded: boolean;
  /** "own": the person wrote it in an editor, so it counts as typed. "picture": `text` is the path. */
  readonly as?: "own" | "picture";
  /** What was pasted before the person went on in the editor. */
  readonly pasted?: readonly Part[];
}

/** A message of several lines, pasting, and the way back to earlier questions, in the line editor that the chat has. */
export function createChatBox({ terminal, output, setRaw, writing, shown, kept: keptBack, takeBack, stop, earlier, search, edit, picture, clipboard, completes, offers, say, thoughts, steps, nextWay, keys: readKeys }: ChatBoxOptions): ChatBox {
  const editor = terminal as unknown as Editor;
  // A terminal that cannot move its cursor (TERM=dumb) cannot draw several lines either.
  const base = process.env.TERM === "dumb" ? undefined : editor._ttyWrite?.bind(terminal);
  let paste: string | null = null, lastKey = 0, lastWord = 0, folded = 0, asked = false, searching: AbortController | null = null;
  // While the AI works: whether the box stands on the screen, and what shows new text when the person pauses.
  let drawn = false, waits = false, idle: NodeJS.Timeout | undefined;
  let pasted: Part[] = [], seen = 0, foreign = false, keys = readKeys(), shape: string = CURSOR.usual;
  const vim = createVimKeys();
  const showCursor = () => {
    const next = !keys.vim ? CURSOR.usual : vim.writes() ? CURSOR.writes : CURSOR.reads;
    if (base !== undefined && next !== shape) { output.write(next); shape = next; }
  };
  /** What was pasted in a line that went out, for when the person takes it up again. */
  const sentAs = new Map<string, readonly Part[]>();
  const again = () => { const parts = sentAs.get(editor.line); if (parts !== undefined) pasted = [...pasted.filter(one => one.folded), ...parts]; };
  const fold = (text: string, own?: readonly Part[]): string => {
    const lines = text.split("\n").length;
    if (lines <= SHOWN_LINES && text.length <= SHOWN_LETTERS) return text;
    const known = pasted.find(one => one.folded && one.text === text && (one.as === "own") === (own !== undefined));
    if (known !== undefined) return known.shown;
    const shown = `[${own === undefined ? "pasted" : "your"} text ${folded += 1}, ${lines} line${lines === 1 ? "" : "s"}]`;
    pasted.push({ shown, text, folded: true, ...(own === undefined ? {} : { as: "own", pasted: own }) });
    return shown;
  };
  const unfold = (line: string): string => pasted.reduce((words, one) => one.folded && one.as !== "picture" ? words.replace(one.shown, () => one.text) : words, line);
  const set = (words: string) => { editor.line = words; editor.cursor = words.length; editor._refreshLine(); };
  const fill = (words: string) => { set(fold(words)); again(); };
  const menu = createChatMenu({ offers, output, line: () => editor.line, set, refresh: () => { editor._refreshLine(); }, column: () => terminal.getCursorPos().cols });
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
    menu.again();
  };
  /** Makes a line of its own for the box, below what the AI wrote so far. */
  const draw = () => {
    if (drawn) return;
    shown(true); drawn = true; editor.prevRows = 0;
    idle = setInterval(() => { const write = Date.now() - lastKey < PAUSE_MS ? null : keptBack(); if (write !== null) above(write); }, 1000);
    idle.unref();
  };
  const leave = () => { if (drawn) { drawn = false; clearInterval(idle); shown(false); } };
  const put = (text: string) => {
    if (writing() === "between" && !drawn) { draw(); set(text); return; }
    // When several keys arrive at once, Node writes the text without counting its rows, and the next drawing would stand below the old one.
    const { isCompletionEnabled } = editor;
    if (text.includes("\n")) editor.isCompletionEnabled = true;
    editor._insertString(text);
    editor.isCompletionEnabled = isCompletionEnabled;
  };

  /** A pasted text and the names in it count by themselves as well, for the person may change the text before sending it. */
  const asPasted = (text: string): Part[] => [text, ...text.match(/@("[^"\n]+"|\S+)/g) ?? []].map(part => ({ shown: part, text: part, folded: false }));
  const addPicture = (image: { readonly path: string; readonly name: string }) => {
    const known = pasted.find(one => one.as === "picture" && one.text === image.path), label = known?.shown ?? `[${/\.pdf$/i.test(image.name) ? "PDF" : "picture"} ${seen += 1}: ${image.name.replace(CONTROLS, "")}]`;
    if (known === undefined) pasted.push({ shown: label, text: image.path, folded: true, as: "picture" });
    put(`${label} `);
  };
  const fromClipboard = () => {
    const found = clipboard();
    if (typeof found === "string") above(() => { say(found); }); else addPicture(found);
  };
  const insertPasted = (raw: string) => {
    // A terminal has no words for a copied picture, so some of them paste nothing.
    if (raw === "") { fromClipboard(); return; }
    let left = 0;
    const text = raw.replace(/\r\n?/g, "\n").replace(CONTROLS, () => { left += 1; return ""; });
    if (left > 0) above(() => { say(`${left} control sign${left === 1 ? " was" : "s were"} left out of the pasted text.`); });
    const image = picture(text);
    if (image !== null) { addPicture(image); return; }
    const shown = fold(text);
    // Short text without a sign that could start a command or attach a file is like typed text.
    if (shown === text && (text.includes("@") || /^\s*[/?]/.test(text))) pasted.push(...asPasted(text));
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
    const before = earlier().map(words => words.replace(CONTROLS, "")).filter(words => words !== "" && !known.has(words)).map(words => fold(words));
    // The record does not say what was pasted. So an earlier question starts no command and attaches no file by itself.
    for (const words of before) if (words.includes("@") || /^\s*[/?]/.test(words)) sentAs.set(words, asPasted(words));
    editor.history?.push(...before);
  };
  const choose = async <T>(ask: (signal: AbortSignal) => Promise<T>): Promise<T> => {
    const wanted = new AbortController();
    searching = wanted;
    try { terminal.pause(); return await ask(wanted.signal); }
    // The list switched the keys of the terminal back; without this the next Enter is lost.
    finally { setRaw(true); terminal.resume(); editor.prevRows = 0; searching = null; }
  };
  const find = async () => {
    load();
    const questions = editor.history?.map(unfold) ?? [];
    if (questions.length === 0) { above(() => { say("There are no earlier questions yet."); }); return; }
    erase();
    const taken = await choose(signal => search(questions, signal));
    if (taken === null) editor._refreshLine(); else fill(taken);
  };
  const write = async (line: string): Promise<string> => {
    const { text, problem } = await choose(() => { setRaw(false); output.write(PASTE_OFF); return edit(unfold(line)); });
    output.write(PASTE_ON);
    if (keys.vim) { shape = ""; showCursor(); } // the editor may have changed it
    if (problem !== undefined) above(() => { say(problem); });
    if (text === null) return line;
    const before = pasted.filter(one => one.as === undefined && line.includes(one.shown)).flatMap(one => asPasted(one.text));
    const own = text.replace(CONTROLS, ""), shown = fold(own, before);
    if (shown === own) pasted.push(...before);
    return shown;
  };

  /** A key while the AI works. True when it is done with. */
  const between = (text: string | undefined, key: Key): boolean => {
    if (key.name === "escape") { stop(); return true; }
    if (key.ctrl === true && key.name === "r") return true;
    if (key.ctrl === true && key.name === "g") { above(() => { say("The editor opens when the answer is there."); }); return true; }
    if (editor.line !== "") {
      if (key.name !== "tab" || completes(editor.line.slice(0, editor.cursor))) return false;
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
    const type = (text: string | undefined, pressed: Key) => {
      const before = lastKey;
      let key = pressed;
      lastKey = Date.now();
      if (searching !== null) { if (key.name === "escape") searching.abort(); return; }
      if (key.name === "paste-start") foreign = writing() === null;
      if (writing() === null) { paste = null; if (key.name === "paste-end") foreign = false; if (key.name === "escape") stop(); base(text, key); return; }
      // A paste that began in a question of AMC belongs there, also when its first line ended the question.
      if (foreign) { if (key.name === "paste-end" || lastKey - before > 1000) foreign = false; if (foreign || key.name === "paste-end") return; }
      lastWord = lastKey;
      if (paste !== null) {
        // The end of a paste can get lost. Then Ctrl+C is the person's key again, not a pasted sign.
        if (key.name === "paste-end" || (key.ctrl === true && key.name === "c" && lastKey - before > 1000)) { const all = paste; paste = null; insertPasted(all); }
        else paste += key.sequence ?? text ?? "";
        return;
      }
      if (key.name === "paste-start") { paste = ""; return; }
      if (key.name === "tab" && key.shift === true) {
        if (writing() === "message") nextWay(); else above(() => { say("Shift+Tab changes the way of working when the answer is there."); });
        return;
      }
      const known = asKnown(key, keys);
      if (known === null) return;
      if (known !== key) { key = known; text = undefined; }
      if (keys.vim) {
        const { words, key: next } = vim.press(text, key, editor);
        showCursor();
        if (words !== null) {
          // While the AI works, an empty box does not stand on the screen.
          if (writing() === "between" && !drawn) { if (words.line === "") return; draw(); }
          editor.line = words.line; editor.cursor = words.cursor; editor._refreshLine(); return;
        }
        if (next === null) return;
        if (next !== key) { key = next; text = undefined; }
        if (key.name === "return" || key.name === "tab" || (key.ctrl === true && key.name === "c")) { vim.fresh(); showCursor(); }
      }
      if (key.ctrl === true && key.name === "t") { above(thoughts); return; }
      if (key.ctrl === true && key.name === "o") { above(steps); return; }
      if (key.ctrl === true && key.name === "v") { fromClipboard(); return; }
      if (key.name === "tab" && completes(editor.line.slice(0, editor.cursor))) editor.isCompletionEnabled = true;
      if (key.name === "enter" || (key.name === "return" && key.meta === true) || key.sequence === SHIFT_ENTER) { put("\n"); return; }
      if (key.name === "return" && editor.line.slice(0, editor.cursor).endsWith("\\")) { base("", { name: "backspace" }); editor._insertString("\n"); return; }
      if (key.ctrl === true && key.name === "c" && editor.line !== "") { if (drawn) erase(); set(""); return; }
      if (writing() === "between" && between(text, key)) return;
      if (key.ctrl === true && key.name === "r") { void find(); return; }
      if (key.ctrl === true && key.name === "g") { const words = editor.line; erase(); set(""); erase(); void write(words).then(set); return; }
      if (key.name === "up" && moveRow(false)) return;
      if (key.name === "down" && moveRow(true)) return;
      if (key.name === "up" && (editor.historyIndex ?? 0) >= (editor.history?.length ?? 0) - 1) load();
      base(text, key);
      if (key.name === "up" || key.name === "down" || (key.ctrl === true && /^[np]$/.test(key.name ?? ""))) again();
    };
    editor._ttyWrite = (text, key = {}) => { // no key: Node's own `write("words")`
      const listens = writing() === "message" && paste === null && searching === null;
      if (listens && menu.takes(key)) return;
      if (key.name === "return" || key.name === "enter" || key.ctrl === true) menu.clear();
      type(text, key);
      if (listens && writing() === "message" && searching === null) menu.look(text !== undefined && key.ctrl !== true && !/^(?:return|enter|tab)$/.test(key.name ?? ""));
      if (!drawn || editor.line !== "" || writing() !== "between") return;
      // The words are gone: sent, they stay above; deleted, their line goes too.
      if (key.name !== "return" && key.name !== "tab") erase();
      leave();
    };
  }
  const listen = () => { if (base !== undefined) output.write(PASTE_ON); };
  // Also after a signal, or the shell behind the chat would get the codes of a paste.
  const off = () => { if (base !== undefined) output.write(`${shape === CURSOR.usual ? "" : CURSOR.usual}${PASTE_OFF}`); };
  const stopped = () => { off(); process.kill(process.pid, "SIGTERM"); };
  process.once("exit", off); process.once("SIGTERM", stopped);
  listen();
  return {
    above, listen, write,
    choose: ask => base === undefined ? null : choose(ask),
    open: words => {
      if (base === undefined) return words.length === 0;
      keys = readKeys(); showCursor();
      const mine = editor.line;
      leave(); editor.prevRows = 0;
      // What the person typed last stands last.
      const all = [...words, mine].filter(part => part !== "").join("\n");
      if (all !== "") set(all);
      return true;
    },
    paused: async signal => {
      const left = () => signal?.aborted === true || base === undefined || writing() !== "between" ? 0 : lastWord + STOPPED_MS - Date.now();
      if (left() > 0 && editor.line !== "") above(() => { say("AMC has a question. It comes when you stop typing, and your words stay here."); });
      for (let wait = left(); wait > 0; wait = left()) await new Promise(go => { setTimeout(go, Math.min(wait, 100)); });
    },
    stash: () => {
      const words = editor.line, latest = editor.history?.[0];
      // An answer to AMC is no earlier question.
      const forget = () => { if (editor.history?.[0] !== latest) editor.history?.shift(); };
      if (base === undefined || writing() !== "between" || words === "") return forget;
      if (drawn) erase();
      editor.line = ""; editor.cursor = 0; leave();
      return () => { forget(); if (writing() === "between") { draw(); set(words); } else editor.line = words; };
    },
    read: line => {
      const own = pasted.filter(one => one.as === "own" && line.includes(one.shown)), written = own.reduce((words, one) => words.replace(one.shown, () => one.text), line);
      const kept = [...pasted, ...own.flatMap(one => one.pasted ?? [])].filter(one => one.as === undefined && written.includes(one.shown));
      const typed = kept.reduce((words, one, at) => words.replace(one.shown, () => `\uE000${at}\uE001`), written);
      if (kept.some(one => !one.folded)) sentAs.set(line, kept.filter(one => !one.folded));
      const pictures = pasted.filter(one => one.as === "picture" && written.includes(one.shown)).map(one => one.text);
      pasted = pasted.filter(one => one.folded); // Up brings a folded one back later
      return { typed, pictures, wait: waits, back: () => { pasted = [...new Set([...pasted, ...kept])]; return line; }, whole: text => text.replace(/\uE000(\d+)\uE001/g, (mark, at: string) => kept[Number(at)]?.text ?? mark) };
    },
    close: () => { clearInterval(idle); process.removeListener("exit", off); process.removeListener("SIGTERM", stopped); off(); }
  };
}
