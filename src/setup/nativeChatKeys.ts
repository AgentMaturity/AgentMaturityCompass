import { settingsOf } from "../settings/settingsStore.js";
import { terminalPerson } from "../you/aboutYouPerson.js";

/** A key as Node's line editor reads it. */
export interface Key { readonly name?: string; readonly sequence?: string; readonly ctrl?: boolean; readonly meta?: boolean; readonly shift?: boolean }

/** What a person can give other keys to in the chat of a terminal, because their terminal or tmux needs the first ones for itself. */
export const CHAT_KEYS = {
  line: { title: "Start a new line", first: "ctrl+j", as: { name: "enter" } },
  search: { title: "Search your earlier questions", first: "ctrl+r", as: { name: "r", ctrl: true } },
  editor: { title: "Open your editor", first: "ctrl+g", as: { name: "g", ctrl: true } },
  thinking: { title: "Show or hide what the AI thinks", first: "ctrl+t", as: { name: "t", ctrl: true } },
  steps: { title: "Show the steps of the last answer", first: "ctrl+o", as: { name: "o", ctrl: true } },
  // A terminal of Windows keeps Ctrl+V for its own pasting, and with a picture in the clipboard it sends nothing.
  picture: { title: "Add the picture from the clipboard", first: process.platform === "win32" ? "alt+v" : "ctrl+v", as: { name: "v", ctrl: true } }
} as const satisfies Record<string, { readonly title: string; readonly first: string; readonly as: Key }>;
export type ChatKeyId = keyof typeof CHAT_KEYS;
const IDS = Object.keys(CHAT_KEYS) as ChatKeyId[];

const named = ({ name, ctrl, meta }: Key): string => name === undefined ? "" : `${ctrl === true ? "ctrl+" : ""}${meta === true ? "alt+" : ""}${name}`;
/** "ctrl+r" as people read it. */
export const inWords = (keys: string): string => keys.split("+").map(part => part.length === 1 ? part.toUpperCase() : part[0]!.toUpperCase() + part.slice(1)).join("+");

/** A terminal sends these as other keys, or it needs them itself. */
const SAME_AS: Readonly<Record<string, string>> = { "ctrl+m": "Enter", "ctrl+i": "Tab", "ctrl+h": "Backspace", "ctrl+j": "the new line" };
/** Why these keys cannot be used for this action, or null. */
export function whyNot(id: ChatKeyId, keys: string): string | null {
  if (keys === CHAT_KEYS[id].first) return null;
  if (keys === "ctrl+c") return "AMC keeps Ctrl+C, so that you can always stop.";
  if (keys === "ctrl+d") return "AMC keeps Ctrl+D, so that you can always leave.";
  if (keys === "ctrl+z") return "AMC keeps Ctrl+Z, so that you can always go back to your shell.";
  if (SAME_AS[keys] !== undefined) return `In a terminal ${inWords(keys)} is the same as ${SAME_AS[keys]}. Take other keys.`;
  return /^(?:(?:ctrl|alt)\+[a-z]|f(?:[1-9]|1[0-2]))$/.test(keys) ? null : "Take Ctrl or Alt with one letter, or F1 to F12, such as ctrl+f.";
}

export interface ChatKeys { readonly vim: boolean; readonly own: Readonly<Partial<Record<ChatKeyId, string>>> }
/** The keys of a person who changed nothing. */
export const FIRST_KEYS: ChatKeys = { vim: false, own: {} };
export const keysFor = (id: ChatKeyId, { own }: ChatKeys): string => own[id] ?? CHAT_KEYS[id].first;
/** The action that has these keys already. */
export const takenBy = (id: ChatKeyId, keys: string, now: ChatKeys): ChatKeyId | undefined => IDS.find(one => one !== id && keysFor(one, now) === keys);

/** What the person at this terminal chose. A name or keys that AMC does not know count as not there, and so do keys that another action has. */
export function readChatKeys(workspace: string): ChatKeys {
  const mine = settingsOf(terminalPerson(workspace), { workspace }), kept: Readonly<Record<string, unknown>> = mine.get("terminal.keys");
  const known = Object.fromEntries(IDS.flatMap(id => { const keys = kept[id]; return typeof keys === "string" && whyNot(id, keys) === null ? [[id, keys]] : []; }));
  return IDS.reduce<ChatKeys>((now, id) => {
    const keys = now.own[id];
    return keys === undefined || takenBy(id, keys, now) === undefined ? now : { ...now, own: Object.fromEntries(Object.entries(now.own).filter(([one]) => one !== id)) };
  }, { vim: mine.get("terminal.vim"), own: known });
}

/** The key as the chat knows it. Null: its action has other keys now, so it does nothing. */
export function asKnown(key: Key, now: ChatKeys): Key | null {
  const pressed = named(key), id = IDS.find(one => keysFor(one, now) === pressed);
  if (id !== undefined) return CHAT_KEYS[id].as;
  // Ctrl+J comes as the key "enter" without Ctrl.
  return IDS.some(one => now.own[one] !== undefined && now.own[one] !== CHAT_KEYS[one].first && pressed === named(CHAT_KEYS[one].as)) ? null : key;
}

/* ---- vim keys ---- */

interface Words { readonly line: string; readonly cursor: number }
/** `words`: the box holds these now. `key`: this key does the work. Both null: nothing happens. */
interface Step { readonly words: Words | null; readonly key: Key | null }
export interface VimKeys {
  /** A key while the person writes. `text` is the letter of it. */
  readonly press: (text: string | undefined, key: Key, words: Words) => Step;
  /** Begins a message anew: letters are written. */
  readonly fresh: () => void;
  /** Whether letters are written now, and not read as commands. */
  readonly writes: () => boolean;
}

const WORD = /[\p{L}\p{N}_]+|[^\s\p{L}\p{N}_]+/gu;
const UNDO = 200;
const rowStart = ({ line, cursor }: Words): number => cursor === 0 ? 0 : line.lastIndexOf("\n", cursor - 1) + 1;
const rowEnd = ({ line, cursor }: Words): number => { const end = line.indexOf("\n", cursor); return end < 0 ? line.length : end; };
/** Where the cursor stands while letters are read as commands: on a letter, never behind the last one of its row. */
const onLetter = (words: Words): Words => {
  const start = rowStart(words), last = [...words.line.slice(start, rowEnd(words))].at(-1);
  return last === undefined ? words : { line: words.line, cursor: Math.min(words.cursor, rowEnd(words) - last.length) };
};
const letterAt = (line: string, at: number): number => at < line.length ? String.fromCodePoint(line.codePointAt(at)!).length : 0;

/** Where a movement ends. `through`: the letter there belongs to it. */
function moved(key: string, words: Words): { readonly to: number; readonly through?: true } | null {
  const { line, cursor } = words, all = [...line.matchAll(WORD)].map(({ index, 0: word }) => ({ from: index, last: index + word.length - 1 }));
  switch (key) {
    // As in vim, cw changes the word under the cursor and leaves the blank behind it. On a blank it is w.
    case "cw": { const word = all.find(({ from, last }) => from <= cursor && cursor <= last); return word === undefined ? moved("w", words) : { to: word.last, through: true }; }
    case "w": return { to: all.find(({ from }) => from > cursor)?.from ?? line.length };
    case "b": return { to: all.filter(({ from }) => from < cursor).at(-1)?.from ?? 0 };
    case "e": return { to: all.find(({ last }) => last > cursor)?.last ?? Math.max(line.length - 1, 0), through: true };
    case "0": return { to: rowStart(words) };
    case "$": return { to: rowEnd(words) };
    default: return null;
  }
}

/** The keys that people with vim in their hands use in a message: move, delete, put back, undo. Not the whole of vim. */
export function createVimKeys(): VimKeys {
  let writes = true, waits: "d" | "c" | null = null, undo: readonly Words[] = [{ line: "", cursor: 0 }], cut = { text: "", row: false };
  const keep = (words: Words): void => { if (undo.at(-1)?.line !== words.line) undo = [...undo.slice(1 - UNDO), words]; };
  const put = (line: string, cursor: number): Step => ({ words: { line, cursor: Math.min(cursor, line.length) }, key: null });
  const nothing: Step = { words: null, key: null };
  const write = (step: Step): Step => { writes = true; return step; };
  const take = (words: Words, from: number, to: number, row = false): Step => {
    const { line } = words;
    keep(words);
    if (to > from) cut = { text: line.slice(from, to), row };
    return put(line.slice(0, from) + line.slice(to), from);
  };
  /** dd takes the row and its end, cc leaves an empty one. */
  const takeRow = (words: Words, whole: boolean): Step => {
    const from = rowStart(words), end = rowEnd(words), { line } = words;
    keep(words);
    cut = { text: line.slice(from, end), row: true };
    if (!whole) return put(line.slice(0, from) + line.slice(end), from);
    const last = end === line.length, next = last ? line.slice(0, Math.max(from - 1, 0)) : line.slice(0, from) + line.slice(end + 1);
    return put(next, last ? rowStart({ line: next, cursor: next.length }) : from);
  };
  const after = (words: Words): number => Math.min(words.cursor + letterAt(words.line, words.cursor), rowEnd(words));

  const command = (letter: string, words: Words): Step => {
    const { line, cursor } = words, pending = waits;
    waits = null;
    if (pending !== null) {
      const done = (step: Step): Step => pending === "c" ? write(step) : step;
      if (letter === pending) return done(takeRow(words, pending === "d"));
      const end = moved(pending === "c" && letter === "w" ? "cw" : letter, words);
      if (end === null) return nothing;
      const to = end.through === true ? end.to + letterAt(line, end.to) : end.to;
      return done(take(words, Math.min(cursor, to), Math.max(cursor, to)));
    }
    switch (letter) {
      case "i": keep(words); return write(nothing);
      case "a": keep(words); return write(put(line, after(words)));
      case "A": keep(words); return write(put(line, rowEnd(words)));
      case "I": keep(words); return write(put(line, rowStart(words)));
      case "o": { keep(words); const end = rowEnd(words); return write(put(`${line.slice(0, end)}\n${line.slice(end)}`, end + 1)); }
      case "d": case "c": waits = letter; return nothing;
      case "x": return take(words, cursor, after(words));
      case "D": return take(words, cursor, rowEnd(words));
      case "C": return write(take(words, cursor, rowEnd(words)));
      case "p": {
        if (cut.text === "" && !cut.row) return nothing;
        keep(words);
        const at = cut.row ? rowEnd(words) : after(words);
        return cut.row ? put(`${line.slice(0, at)}\n${cut.text}${line.slice(at)}`, at + 1) : put(line.slice(0, at) + cut.text + line.slice(at), at + cut.text.length - 1);
      }
      case "u": {
        const back = undo.filter(one => one.line !== line).at(-1);
        if (back === undefined) return nothing;
        undo = undo.slice(0, undo.lastIndexOf(back));
        return { words: back, key: null };
      }
      case "h": return { words: null, key: cursor > rowStart(words) ? { name: "left" } : null };
      case "l": return { words: null, key: after(words) < rowEnd(words) ? { name: "right" } : null };
      case "j": return { words: null, key: { name: "down" } };
      case "k": return { words: null, key: { name: "up" } };
      default: { const end = moved(letter, words); return end === null ? nothing : put(line, end.to); }
    }
  };

  return {
    writes: () => writes,
    fresh: () => { writes = true; waits = null; undo = [{ line: "", cursor: 0 }]; },
    press(text, key, { line, cursor }) {
      const words = { line, cursor }; // the box itself changes
      if (writes) {
        // In an empty box there is nothing to move in, so Esc stops the AI at once.
        if (key.name !== "escape" || words.line === "") return { words: null, key };
        writes = false;
        // Drawn anew, for Node leaves the rest of a row as it was when several keys come at once.
        const before = [...line.slice(rowStart(words), cursor)].at(-1)?.length ?? 0;
        return put(line, cursor - before);
      }
      if (key.name === "escape" && waits !== null) { waits = null; return nothing; }
      if (key.ctrl === true || key.meta === true || text === undefined || !/^[^\x00-\x1f\x7f]+$/.test(text)) { waits = null; return { words: null, key }; }
      const step = command(text, onLetter(words));
      return step.words === null || writes ? step : { ...step, words: onLetter(step.words) };
    }
  };
}
