/**
 * The list under the line while a person types a command, as in other programs of this kind. The arrow keys put a name into
 * the line, Tab takes it, Esc closes the list, and Enter sends what stands in the line. The line editor of the chat clears
 * everything below its line at each drawing, so the list has nothing of its own to take away.
 */
import chalk from "chalk";
import { escapeTerminalControls } from "../utils/terminalEscape.js";
import type { ChatCommand } from "./chat-commands/command.js";

/** `later`: it comes when the person typed a letter of it, not at the bare sign. */
export interface MenuRow { readonly name: string; readonly words: string; readonly takes?: string | undefined; readonly later?: boolean }

const ROWS = 8, NAMES = 24;

/** Each command, then the other names that it has. */
export const commandRows = (commands: readonly ChatCommand[]): readonly MenuRow[] => [
  ...commands.map(one => ({ name: `/${one.name}`, takes: one.words, words: one.description, later: one.pro === true })),
  ...commands.flatMap(one => (one.also ?? []).map(name => ({ name: `/${name}`, takes: one.words, words: one.description, later: true })))
];

export interface ChatMenuOptions {
  /** What can stand here now, asked again each time the list opens. */
  readonly offers: () => readonly MenuRow[];
  readonly line: () => string;
  /** Puts these words into the line and draws it again, with nothing below. */
  readonly set: (words: string) => void;
  /** Draws the line again, with nothing below. */
  readonly refresh: () => void;
  readonly column: () => number;
  readonly output: { write(text: string): unknown; readonly columns?: number; readonly rows?: number };
}

export function createChatMenu({ offers, line, set, refresh, column, output }: ChatMenuOptions) {
  let all: readonly MenuRow[] | null = null, found: readonly MenuRow[] = [], at = -1, typed = "", closed = false;
  const open = () => found.length > 0;
  const draw = (): void => {
    const most = Math.min(ROWS, (output.rows ?? 24) - 2), names = found.length > most ? most - 1 : most, from = Math.max(0, at - names + 1), left = found.length - from - names;
    if (most < 2) return;
    const rows = found.slice(from, from + names).map(({ name, takes, words }, row) => {
      const text = escapeTerminalControls(`${`${name}${takes === undefined ? "" : ` ${takes}`}`.padEnd(NAMES)} ${words}`).slice(0, Math.max(10, (output.columns ?? 80) - 4));
      return from + row === at ? chalk.cyan(`> ${text}`) : `  ${text}`;
    });
    if (found.length > most) rows.push(chalk.dim(left > 0 ? `  ${left} more. Type a letter, or press the down arrow.` : "  These are all."));
    // A row with wide letters stops at the edge of the window, so the way back up is always the same.
    output.write(`\x1b[?7l${rows.map(row => `\r\n${row}`).join("")}\x1b[?7h\x1b[${rows.length}A\r${column() > 0 ? `\x1b[${column()}C` : ""}`);
  };
  const forget = (): void => { found = []; all = null; at = -1; typed = ""; };
  return {
    /** The list again, after something was written above the line. */
    again: (): void => { if (open()) draw(); },
    /** Takes the list off the screen before the line goes away. */
    clear: (): void => { if (open()) { forget(); refresh(); } },
    /** A key for the list. False: it belongs to the line. */
    takes: (key: { readonly name?: string | undefined; readonly ctrl?: boolean | undefined; readonly meta?: boolean | undefined; readonly shift?: boolean | undefined }): boolean => {
      if (!open()) return false;
      // Node calls Esc alone a key with meta.
      if (key.name === "escape") { closed = true; forget(); refresh(); return true; }
      if (key.ctrl === true || key.meta === true || key.shift === true) return false;
      if (key.name === "up" || key.name === "down") {
        at = key.name === "down" ? (at + 1) % found.length : (at <= 0 ? found.length : at) - 1;
        set(found[at]!.name); draw();
        return true;
      }
      if (key.name === "tab") { const { name } = found[Math.max(at, 0)]!; forget(); set(`${name} `); return true; }
      return false;
    },
    /** After each other key. `wrote`: the person wrote or took away a letter; an earlier question that comes back opens no list. */
    look: (wrote: boolean): void => {
      const now = line();
      if (!now.startsWith("/")) closed = false;
      if (open() && (now === typed || now === found[at]?.name)) return;
      const was = open(), before = all;
      forget();
      if (!closed && (wrote || was) && /^\/[A-Za-z0-9_-]*$/.test(now)) {
        all = before ?? offers(); typed = now;
        found = all.filter(row => row.name.startsWith(now.toLowerCase()) && (now !== "/" || row.later !== true));
        // One name that stands there whole needs no list.
        if (found.length === 1 && found[0]!.name === now) found = [];
      }
      if (was || open()) refresh();
      if (open()) draw();
    }
  };
}
