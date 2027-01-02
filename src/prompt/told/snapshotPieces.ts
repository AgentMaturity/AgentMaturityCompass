/**
 * The words that AMC put together for an AI, taken apart again into the parts that they were made of. The record holds
 * them as one text. The signed list of parts names each part with a mark of its words, so a part is found by its mark.
 * The files of a folder stand between AMC's own lines, and the words about a person begin with fixed ones, so these are
 * found by that. What fits nowhere comes back as `rest`: nothing is left out in silence.
 */
import { createHash } from "node:crypto";
import { ABOUT_YOU_CONTEXT, aboutYouPiece } from "../context/aboutYouContext.js";
import type { CompositionSource } from "../context/compositionProvenance.js";
import { TIME_CONTEXT, WORKSPACE_INSTRUCTIONS_CONTEXT } from "../context/contextTypes.js";
import { isUnchangedLine } from "../context/unchangedParts.js";

const GAP = "\n\n";

/** One part. `name` is the one of the signed list; null when no name fits, and `names` are then the ones that are left. */
export interface Piece { readonly name: string | null; readonly text: string; readonly names?: readonly string[] }

/** Where a text ends that begins at the start of `text`, ends at a blank line or at the end, and has this mark. */
function endOf(text: string, digest: string): number | null {
  // The mark is the sha256 of the words as JSON (../context/compositionProvenance.ts), so one pass can try every end.
  const hash = createHash("sha256").update('"');
  for (let from = 0; from <= text.length;) {
    const gap = text.indexOf(GAP, from === 0 ? 0 : from + 1), end = gap < 0 ? text.length : gap;
    hash.update(JSON.stringify(text.slice(from, end)).slice(1, -1));
    if (hash.copy().update('"').digest("hex") === digest) return end;
    if (gap < 0) return null;
    from = end;
  }
  return null;
}

/** The text up to where `goesOn` says no for a piece between two blank lines. */
function whileIn(text: string, goesOn: (piece: string) => boolean): number {
  let at = 0;
  while (at < text.length) {
    const start = at === 0 ? 0 : at + GAP.length, gap = text.indexOf(GAP, start), end = gap < 0 ? text.length : gap;
    if (!goesOn(text.slice(start, end))) break;
    at = end;
  }
  return at;
}

/** The first lines that AMC writes above the files of a folder. Older records can hold older words behind these. */
const ABOVE_FILES = ["Some workspace instructions could not be", "Workspace instructions follow", "This folder's instruction files"];
const FILE = /^(?:(?:Instructions|Workspace data) from (?<name>[^\n]+?) \([a-z]+ scope; |Imported by (?<by>[^\n]+?) from (?<taken>[^\n]+?) \()sha256 (?<sha256>[a-f0-9]{64})[^\n]*:\n\n\[amc: (?<label>file [^\n]*? (?<id>[a-f0-9]{12}));[^\n]*\n/;

/** One file of the folder as it went out, with AMC's own lines around it. */
export interface FilePiece { readonly name: string; readonly takenInBy: string | null; readonly sha256: string; readonly text: string; readonly words: string }

function fileAt(text: string): FilePiece | null {
  const head = FILE.exec(text), { name, taken, by, sha256, label } = head?.groups ?? {};
  if (head === null || label === undefined) return null;
  // Such a line cannot stand in the file itself: AMC rewrites it there (src/utils/untrustedFence.ts).
  const close = text.indexOf(`\n[amc: end of ${label}`, head[0].length - 1), end = close < 0 ? -1 : text.indexOf("]", close + 1);
  return end < 0 ? null : { name: name ?? taken!, takenInBy: by ?? null, sha256: sha256!, text: text.slice(0, end + 1), words: text.slice(head[0].length, close) };
}

/** The part with the rules of a folder: AMC's own words about the files, then the files. */
export function filesIn(part: string): { readonly amc: string; readonly files: readonly FilePiece[]; readonly length: number } {
  let at = whileIn(part, piece => ABOVE_FILES.some(words => piece.startsWith(words)));
  const amc = part.slice(0, at), files: FilePiece[] = [];
  for (;;) {
    const start = at === 0 ? 0 : at + GAP.length, file = at > 0 && !part.startsWith(GAP, at) ? null : fileAt(part.slice(start));
    if (file === null) return { amc, files, length: at };
    files.push(file);
    at = start + file.text.length;
  }
}

/** How much of `text`, from its start, is the part with this name. Zero when it does not stand here. */
function lengthOf({ id, digest }: CompositionSource, text: string): number {
  const first = text.slice(0, text.includes(GAP) ? text.indexOf(GAP) : undefined);
  if (id === ABOUT_YOU_CONTEXT) return whileIn(text, piece => aboutYouPiece(piece) !== null);
  const workspace = id === WORKSPACE_INSTRUCTIONS_CONTEXT;
  if (isUnchangedLine(first)) return first.startsWith("Workspace instructions") === workspace ? first.length : 0;
  if (id === TIME_CONTEXT) return first.startsWith("Time sampled while preparing turn ") ? first.length : 0;
  return workspace ? filesIn(text).length : endOf(text, digest) ?? 0;
}

/** Takes a text apart. `sources` are the parts of the signed list, in their order. */
export function piecesOf(text: string, sources: readonly CompositionSource[]): readonly Piece[] {
  const pieces: Piece[] = [], open: string[] = [];
  let left = text;
  for (const source of sources) {
    const length = left === "" ? 0 : lengthOf(source, left);
    if (length === 0) { open.push(source.id); continue; }
    pieces.push({ name: source.id, text: left.slice(0, length) });
    left = left.slice(length + GAP.length);
  }
  if (left === "") return pieces;
  // One part whose words changed on their way into the record (a key was taken out) has no fitting mark. The clock stands last.
  const clock = open.includes(TIME_CONTEXT) ? left.lastIndexOf(`${GAP}Time sampled while preparing turn `) : -1, names = open.filter(name => clock < 0 || name !== TIME_CONTEXT);
  pieces.push({ name: names.length === 1 ? names[0]! : null, text: clock < 0 ? left : left.slice(0, clock), names });
  if (clock >= 0) pieces.push({ name: TIME_CONTEXT, text: left.slice(clock + GAP.length) });
  return pieces;
}
