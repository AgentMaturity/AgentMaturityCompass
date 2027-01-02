import { stripVTControlCharacters } from "node:util";
import chalk from "chalk";
import { escapeTerminalControls } from "../tools/builtin/askUserTool.js";
import { colourCode } from "./terminalCode.js";

/**
 * A small Markdown renderer for a terminal: headings, lists, quotes, tables, fenced code, links and inline
 * `code`/**bold**, word-wrapped at the terminal width. Text is escaped before it is styled, so model text can never draw its own terminal controls.
 * Colour follows chalk, which the CLI turns off for NO_COLOR, --no-color, TERM=dumb and a non-terminal.
 */
export interface MarkdownState {
  inCode: boolean;
  /** What stands behind the frame of the code. */
  label?: string;
  /** The lines of a table that has not ended yet; null in one that is too long and comes out as it is. */
  table?: string[] | null;
}

const WIDTH_CAP = 200;
/** A table with more rows comes out as it is. Its head and the line below it do not count. */
const TABLE_ROWS = 200;

function visibleLength(text: string): number {
  return stripVTControlCharacters(text).length;
}

/** Word-wrap one line to `width` columns (null: no wrap), indenting continuation lines with `indent`. */
export function wrapLine(text: string, width: number | null, indent?: string): string[] {
  if (text.includes("\n")) return text.split("\n").flatMap(line => wrapLine(line, width, indent));
  const limit = width === null ? null : Math.min(width, WIDTH_CAP) - 1;
  if (limit === null || limit < 20 || visibleLength(text) <= limit) return [text];
  // Continuation lines keep the line's own indentation unless the caller names one.
  const lead = /^ */.exec(text)![0];
  indent ??= lead;
  const lines: string[] = [];
  let current = lead;
  for (const word of text.slice(lead.length).split(" ")) {
    const candidate = current.trim() === "" ? current + word : `${current} ${word}`;
    if (visibleLength(candidate) <= limit || stripVTControlCharacters(current).trim() === "") { current = candidate; continue; }
    lines.push(current);
    current = indent + word;
  }
  if (current !== "") lines.push(current);
  return lines;
}

/** A sentence of AMC for this terminal, broken between words. Never for what a call holds: there a break looks like a part of it. */
export const ownSentence = (text: string): string => wrapLine(text, process.stdout.columns ?? null).join("\n");

const INLINE = /(?<!`)`(?<code>[^`\n]+)`(?!`)|!?\[(?<name>[^[\]\n]*)\]\((?<address>(?:[^\s()]|\([^\s()]*\))+)(?<title>\s+"[^"\n]*")?\)|\*\*(?<bold>[^*]+)\*\*/g;

/** Code, bold words and links. The address of a link always stands there: its name can say something else. */
export function inline(text: string): string {
  return text.replace(INLINE, (...found: unknown[]) => {
    const { code, name, address, title, bold } = found.at(-1) as Record<string, string | undefined>;
    if (code !== undefined) return chalk.cyan(code);
    if (bold !== undefined) return chalk.bold(inline(bold));
    return name === "" || name === address ? address! : `${inline(name!)} (${address!}${title ?? ""})`;
  });
}

const LONGEST_PIECE = 400;

/** The last space at which these words can be shown already: not inside a link or bold words, and not in half a one. -1: none. */
export function lastBreak(text: string): number {
  // Half a link waits for its end, but not for ever.
  if (text.length > LONGEST_PIECE) return text.lastIndexOf(" ");
  const closed = text.replace(INLINE, found => "x".repeat(found.length));
  const open = closed.search(/`|\*\*|!?\[[^\]]*(?:$|\](?:$|\(\S*(?:\s+(?:"[^"]*"?)?)?$))/);
  return closed.lastIndexOf(" ", open < 0 ? undefined : open);
}

/** Columns that a text takes: some signs of Asia and pictures take two, and accents none. */
const columnsOf = (text: string): number => [...stripVTControlCharacters(text)].reduce((sum, sign) => sum
  + (/[\p{Mark}\u200d\ufe0f]/u.test(sign) ? 0 : /[\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe6f\uff00-\uff60\uffe0-\uffe6]|\p{Emoji_Presentation}/u.test(sign) ? 2 : 1), 0);

const cellsOf = (row: string): string[] => row.trim().replace(/^\|/, "").replace(/(?<!\\)\|$/, "").split(/(?<!\\)\|/).map(cell => cell.trim().replaceAll("\\|", "|"));

/** A table in columns, or one line for each cell when the window is too narrow or a screen reader reads it. */
function tableLines(held: readonly string[], width: number | null): string[] {
  const under = held.length < 2 ? [] : cellsOf(held[1]!);
  if (under.length === 0 || !under.every(cell => /^:?-+:?$/.test(cell))) return held.flatMap(line => wrapLine(inline(line), width));
  const rows = held.filter((_line, at) => at !== 1).map(line => cellsOf(line).map(inline)), count = Math.max(...rows.map(row => row.length));
  const wide = Array.from({ length: count }, (_none, at) => Math.max(...rows.map(row => columnsOf(row[at] ?? ""))));
  const [head, ...body] = rows as [string[], ...string[][]];
  const limit = width === null ? Number.POSITIVE_INFINITY : Math.min(width, WIDTH_CAP) - 1;
  if (body.length > 0 && (process.env.SCREEN_READER || 2 + wide.reduce((sum, one) => sum + one + 3, -3) > limit)) {
    return body.flatMap((row, nth) => [...(nth === 0 ? [] : [""]),
      ...Array.from({ length: count }, (_none, at) => `${head[at] ? `${chalk.bold(head[at])}: ` : ""}${row[at] ?? ""}`).filter(line => line !== "").flatMap(line => wrapLine(line, width, "  "))]);
  }
  const line = (row: readonly string[], style: (text: string) => string = text => text) => `  ${wide.map((room, at) => {
    const cell = row[at] ?? "", free = " ".repeat(room - columnsOf(cell)), how = under[at] ?? "";
    const left = !how.endsWith(":") ? "" : how.startsWith(":") ? free.slice(0, Math.floor(free.length / 2)) : free;
    return `${left}${cell === "" ? "" : style(cell)}${free.slice(left.length)}`;
  }).join(chalk.dim(" │ "))}`.trimEnd();
  return [line(head, chalk.bold), chalk.dim(`  ${wide.map(room => "─".repeat(room)).join("─┼─")}`), ...body.map(row => line(row))];
}

/** What was held back until the end of a table. */
export function endMarkdown(state: MarkdownState, width: number | null): string[] {
  const held = state.table;
  state.table = undefined;
  return held ? tableLines(held, width) : [];
}

/** Render one complete source line; returns the terminal lines it becomes. */
export function renderMarkdownLine(source: string, state: MarkdownState, width: number | null): string[] {
  const line = escapeTerminalControls(source.replace(/\r$/, ""));
  if (!state.inCode && /^\s*\|/.test(line)) {
    if (state.table === null) return [line];
    const held = state.table = [...state.table ?? [], line];
    if (held.length <= TABLE_ROWS + 2) return [];
    state.table = null;
    return held;
  }
  return [...endMarkdown(state, width), ...lineOutsideTable(line, state, width)];
}

function lineOutsideTable(line: string, state: MarkdownState, width: number | null): string[] {
  if (/^\s*(```|~~~)/.test(line)) {
    state.inCode = !state.inCode;
    const label = line.trim().replace(/^(```|~~~)/, "");
    state.label = label;
    return state.inCode && label ? [chalk.dim(`  ── ${label}`)] : [];
  }
  // A line that begins like a step of AMC gets a bar, so that nobody takes the words of an AI for a step.
  const bar = /^\s*[✓✗○▸?]/.test(line) ? "│ " : "";
  if (state.inCode) return [`  ${bar}${colourCode(line, state.label ?? "")}`];
  if (bar !== "" && /^\s/.test(line)) return lineOutsideTable(line.trimStart(), state, width);
  const heading = /^(#{1,6})\s+(.*)$/.exec(line);
  if (heading) return wrapLine(chalk.bold(heading[1]!.length <= 2 ? chalk.underline(heading[2]!) : heading[2]!), width);
  const bullet = /^(\s*)[-*+]\s+(.*)$/.exec(line);
  if (bullet) {
    const pad = `${bullet[1]!}  `;
    return wrapLine(`${pad}• ${inline(bullet[2]!)}`, width, `${pad}  `);
  }
  const numbered = /^(\s*)(\d+[.)])\s+(.*)$/.exec(line);
  if (numbered) {
    const pad = `${numbered[1]!}  `;
    return wrapLine(`${pad}${numbered[2]!} ${inline(numbered[3]!)}`, width, `${pad}${" ".repeat(numbered[2]!.length + 1)}`);
  }
  const quote = /^>\s?(.*)$/.exec(line);
  if (quote) return wrapLine(chalk.dim(`│ ${quote[1]!}`), width, chalk.dim("│ "));
  if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) return [chalk.dim("─".repeat(Math.min(width ?? 40, 40)))];
  return wrapLine(inline(line), width);
}

/** Render a whole Markdown text. */
export function renderMarkdown(text: string, width: number | null): string[] {
  const state: MarkdownState = { inCode: false };
  return [...text.split("\n").flatMap(line => renderMarkdownLine(line, state, width)), ...endMarkdown(state, width)];
}
