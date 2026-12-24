/**
 * A change in the form that `git diff` prints, cut into parts that an AI reads whole. Every line of a part knows its file
 * and its line there. A text that does not hold together is refused: a line that AMC does not understand is never left out
 * without a word.
 */
import { neutraliseAmcMarkers } from "../utils/untrustedFence.js";
import { oneLineText } from "../utils/terminalEscape.js";
import { NOT_A_CHANGE, ReviewRefusal } from "./reviewWords.js";

/** "old" is a line that the change takes away; its number counts in the file as it was. */
export type Side = "new" | "old";
interface ChangedLine { readonly text: string; readonly side: Side; readonly line: number }
export interface ChangedPlace { readonly head: string; readonly from: number; readonly lines: readonly ChangedLine[] }
export interface ChangedFile {
  readonly path: string;
  /** The earlier name of a file that has a new one now, or the file that it was copied from. */
  readonly was: string | null;
  readonly kind: "new" | "removed" | "renamed" | "changed";
  /** Other rights, for example. */
  readonly notes: readonly string[];
  readonly places: readonly ChangedPlace[];
  /** Git gives no lines for it: a picture, another file that is no text, or an unfinished merge. */
  readonly noLines: boolean;
}

type Draft = { -readonly [Key in keyof ChangedFile]: ChangedFile[Key] } & { notes: string[]; places: ChangedPlace[] };
const PLACE = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/;
const ESCAPED: Readonly<Record<string, string>> = { n: "\n", t: "\t", r: "\r", a: "\x07", b: "\b", f: "\f", v: "\v" };

/** Git writes a name with a quote, a tab or a letter outside ASCII as "a/\303\266.ts". */
function plainName(written: string): string {
  if (!written.startsWith("\"")) return written.replace(/\t.*$/, "");
  const bytes: Buffer[] = [];
  for (const [, octal, sign, other] of written.slice(1, written.lastIndexOf("\"")).matchAll(/\\([0-7]{3})|\\(.)|([^\\]+)/gs)) {
    bytes.push(octal !== undefined ? Buffer.from([Number.parseInt(octal, 8) & 255]) : Buffer.from(sign !== undefined ? ESCAPED[sign] ?? sign : other!));
  }
  return Buffer.concat(bytes).toString("utf8");
}
/** Without the letter that Git puts before a name; null for the file that is not there. */
const nameOf = (written: string): string | null => { const name = plainName(written); return name === "/dev/null" ? null : name.replace(/^[abciow]\//, ""); };

/** The name in `diff --git a/x b/x`. It stands there twice, and it may hold spaces. The lines below say it again when it changed. */
function headName(rest: string): string {
  const quoted = /^("(?:\\.|[^"\\])*") /.exec(rest);
  return nameOf(quoted === null ? rest.slice(0, (rest.length - 1) / 2) : quoted[1]!) ?? rest;
}

export function readChange(text: string): ChangedFile[] {
  const lines = text.split("\n"), files: Draft[] = [];
  if (lines.at(-1) === "") lines.pop();
  let file: Draft | null = null;
  const begin = (path: string): Draft => { const one: Draft = { path, was: null, kind: "changed", notes: [], places: [], noLines: false }; files.push(one); return one; };
  for (let at = 0; at < lines.length; at++) {
    const line = lines[at]!.replace(/\r$/, ""), next = lines[at + 1]?.replace(/\r$/, "");
    const merge = /^diff --(?:cc|combined) (.+)$/.exec(line);
    if (merge !== null) { file = begin(plainName(merge[1]!)); file.noLines = true; continue; }
    if (line.startsWith("diff --git ")) { file = begin(headName(line.slice(11))); continue; }
    if (line.startsWith("--- ") && next?.startsWith("+++ ")) {
      const before = nameOf(line.slice(4)), after = nameOf(next.slice(4));
      if (file === null || file.places.length > 0) file = begin(after ?? before ?? "");
      file.path = after ?? before ?? file.path;
      if (before === null) file.kind = "new"; else if (after === null) file.kind = "removed";
      at += 1;
      continue;
    }
    if (file === null || file.noLines) continue; // A letter before the change, or the bytes of a picture.
    const place = PLACE.exec(line);
    if (place !== null) {
      const read = readPlace(lines, at, place);
      file.places.push(read.place);
      at = read.last;
    } else if (file.places.length > 0) {
      // A letter with a change ends with "-- " and the version of Git. Any other line of this kind belongs to a place whose numbers are wrong.
      if (/^[-+ \\]/.test(line) && line !== "-- " && line !== "--") throw new ReviewRefusal(NOT_A_CHANGE);
    } else header(file, line);
  }
  if (files.length === 0 && text.trim() !== "") throw new ReviewRefusal(NOT_A_CHANGE);
  return files;
}

function header(file: Draft, line: string): void {
  const [, word, value] = /^(new file|deleted file|rename from|rename to|copy from|copy to|old mode|new mode|Binary files|GIT binary patch)(?: (.*))?$/.exec(line) ?? [];
  if (word === "new file") file.kind = "new";
  else if (word === "deleted file") file.kind = "removed";
  else if (word === "rename from") { file.kind = "renamed"; file.was = plainName(value ?? ""); }
  else if (word === "copy from") file.was = plainName(value ?? "");
  else if (word === "rename to" || word === "copy to") file.path = plainName(value ?? "");
  else if (word === "old mode" || word === "new mode") file.notes.push(line);
  else if (word !== undefined) file.noLines = true;
}

function readPlace(lines: readonly string[], start: number, place: RegExpExecArray): { readonly place: ChangedPlace; readonly last: number } {
  let before = Number(place[1]), after = Number(place[3]), old = Number(place[2] ?? 1), fresh = Number(place[4] ?? 1), at = start;
  const read: ChangedLine[] = [];
  while (old > 0 || fresh > 0) {
    const line = lines[++at], mark = line === "" || line === "\r" ? " " : line?.[0]; // Some programs leave out the space of an empty line.
    if (mark === "\\") continue;
    if (mark === "-" && old > 0) { read.push({ text: line!, side: "old", line: before++ }); old -= 1; }
    else if (mark === "+" && fresh > 0) { read.push({ text: line!, side: "new", line: after++ }); fresh -= 1; }
    else if (mark === " " && old > 0 && fresh > 0) { read.push({ text: line === "" ? " " : line!, side: "new", line: after++ }); before += 1; old -= 1; fresh -= 1; }
    else throw new ReviewRefusal(NOT_A_CHANGE);
  }
  while (lines[at + 1]?.startsWith("\\")) at += 1; // "\ No newline at end of file"
  return { place: { head: lines[start]!.replace(/\r$/, ""), from: Number(place[3]), lines: read }, last: at };
}

interface PartLine { readonly text: string; readonly file: string; readonly side: Side; readonly line: number | null }
export interface ChangePart {
  /** What the AI reads: each line behind its number, so that it can name one without counting. */
  readonly text: string;
  readonly lines: readonly PartLine[];
  readonly files: readonly string[];
}

const NUMBER = 7; // Five digits, a space and the end of the line.
const WORDS = { new: "new file", removed: "removed file", renamed: "renamed file", changed: "changed file" } as const;

/** Pieces of at most `most` characters. A letter that takes two places in a string stays whole. */
function pieces(text: string, most: number): string[] {
  const cut: string[] = [];
  for (let at = 0; at < text.length || cut.length === 0;) {
    let end = Math.min(text.length, at + most);
    if (end < text.length && /[\ud800-\udbff]/.test(text[end - 1]!)) end -= 1;
    cut.push(text.slice(at, end));
    at = end;
  }
  return cut;
}

/** File by file, and a long file place by place. No part is longer than `limit`. */
export function changeParts(files: readonly ChangedFile[], limit: number): ChangePart[] {
  const done: ChangePart[] = [];
  let lines: PartLine[] = [], size = 0;
  const close = (): void => {
    if (lines.length > 0) done.push({ text: lines.map((line, at) => `${at + 1} ${line.text}`).join("\n"), lines, files: [...new Set(lines.map(line => line.file))] });
    lines = []; size = 0;
  };
  const cost = (all: readonly PartLine[]): number => all.reduce((sum, line) => sum + line.text.length + NUMBER, 0);
  for (const file of files) {
    // Markers that look like AMC's own are taken out line by line, before anything is counted.
    const row = (text: string, side: Side, line: number | null): PartLine => ({ text: neutraliseAmcMarkers(text).text, file: file.path, side, line });
    const title = (again: boolean): PartLine[] => [row(oneLineText(`File: ${file.path} (${WORDS[file.kind]}${file.was === null ? "" : `, was ${file.was}`}${again ? ", goes on" : ""})`, 600), "new", null)];
    const notes = file.notes.map(note => row(oneLineText(note, 100), "new", null));
    const places = file.places.map(place => [...pieces(place.head, limit / 4).slice(0, 1).map(text => row(text, "new", place.from || null)),
      ...place.lines.flatMap(line => pieces(line.text.slice(1), limit / 4).map(piece => row(line.text[0]! + piece, line.side, line.line)))]);
    const add = (some: readonly PartLine[]): void => { lines.push(...some); size += cost(some); };
    const fits = (some: readonly PartLine[]): boolean => size + cost(some) <= limit;
    if (!fits([...title(false), ...notes, ...places.flat()])) close();
    add([...title(false), ...notes]);
    for (const place of places) {
      if (!fits(place) && lines.length > 1 + notes.length) { close(); add(title(true)); }
      if (fits(place)) { add(place); continue; }
      for (const line of place) {
        if (!fits([line])) { close(); add(title(true)); }
        add([line]);
      }
    }
  }
  close();
  return done;
}
