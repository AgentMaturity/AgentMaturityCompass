/**
 * AMC's one delimiter for text that comes from outside the person and the signed configuration (HP-20): a tool's added
 * context, an MCP tool's result, description and argument schema, a skill body, a workspace instruction file. Web fetch
 * and compaction summaries keep their own fence lines (changing them would change recorded bytes other code matches) but
 * pass their text through {@link neutraliseAmcMarkers} too.
 *
 *   [amc: <source> <id>; <note>; it ends only at AMC's closing line with id <id>]
 *   <text>
 *   [amc: end of <source> <id>]
 *
 * WHAT IS REWRITTEN. Before the text is placed, every place where an opening bracket of any kind (Unicode category Ps:
 * `[`, `(`, `{`, fullwidth and mathematical brackets) is followed, after optional spaces, escaped line breaks (`\n`,
 * `\t` as written in JSON), combining marks and invisible characters, by letters that read as `amc` (case, NFKC,
 * combining marks, small capitals and the Latin, Greek and Cyrillic look-alikes in the repo's confusable table folded),
 * and then by a colon or one of the words AMC's lines use (`end`, `file`, `result`, ...) becomes `(quoted marker)`. So the common ways to fake AMC's lines are gone wherever they appear, not only at a line
 * start.
 *
 * WHAT IS NOT. A marker built from characters outside that folded set (an HTML entity, base64, a letter look-alike the
 * table does not list) can still appear inside the fence. It does not close it: the fence ends only at AMC's exact
 * closing line with this fence's id, and the header tells the model so. The fence labels data; it does not make the
 * text safe.
 *
 * The id is the text's own digest unless the caller passes one, so the same text always renders to the same bytes
 * (context is rebuilt every step, and `agent-loop verify` re-derives request bytes).
 */
import { foldName, foldLimit } from "../dataflow/textViews.js";
import { sha256Hex } from "./hash.js";

/** What a rewritten marker becomes: visible ASCII, and no bracket is followed by `amc`, so it cannot match again. */
const QUOTED_MARKER = "(quoted marker)";
/** Look-alikes the confusable table in textViews.ts does not fold: small capitals, Latin alpha, Greek lunate sigma. */
const EXTRA: Readonly<Record<string, string>> = Object.freeze({ "\u1D00": "a", "\u1D0D": "m", "\u1D04": "c", "\u0251": "a", "\u03F2": "c", "\u03C2": "c",
  "\u0391": "a", "\u039C": "m", "\u03F9": "c", "\uA789": ":", "\u2236": ":" });
const GAP = String.raw`(?:\s|\\[nrt])*`;
// After `amc`: a colon, or one of the words AMC's own lines use, so prose like "(AMC)" or "[AMC docs]" is left alone.
const MARKER = new RegExp(String.raw`\p{Ps}${GAP}a${GAP}m${GAP}c${GAP}(?::|(?:end|file|result|description|skill|context|model|untrusted|quoted)(?![a-z]))`, "giu");
const FOLDED = new Map<number, string>();

/** One code point as the marker match reads it: folded, combining marks dropped, extra look-alikes mapped. */
function readAs(code: number): string {
  let folded = FOLDED.get(code);
  if (folded === undefined) {
    folded = [...foldName(String.fromCodePoint(code)).normalize("NFD").replace(/\p{M}/gu, "")].map(char => EXTRA[char] ?? char).join("");
    if (FOLDED.size < 65_536) FOLDED.set(code, folded);
  }
  return folded;
}

/**
 * `text` with every part that reads as an AMC marker replaced by {@link QUOTED_MARKER}, how many there were, and where
 * each replacement sits in the returned text (`[start, end)`), so a reader can tell AMC's words from the source's.
 */
export function neutraliseAmcMarkers(text: string): { readonly text: string; readonly rewritten: number; readonly spans: ReadonlyArray<readonly [number, number]> } {
  if (!/[\p{Ps}]/u.test(text)) return { text, rewritten: 0, spans: [] };
  const view: string[] = [], from: number[] = [];
  const limit = foldLimit(text.length);
  let length = 0;
  for (let index = 0; index < text.length;) {
    const code = text.codePointAt(index)!;
    const read = code < 0x80 ? text[index]! : readAs(code);
    length += read.length;
    // A fold that grows past its limit fails closed: the text is made ASCII first and checked the same way.
    if (length > limit) return neutraliseAmcMarkers(text.replace(/[^\t\n\r -~]/g, "?"));
    for (const char of read) { view.push(char); from.push(index); }
    index += code > 0xffff ? 2 : 1;
  }
  let out = "", at = 0, rewritten = 0;
  const spans: Array<readonly [number, number]> = [];
  for (const match of view.join("").matchAll(MARKER)) {
    const first = from[match.index]!, last = from[match.index + match[0].length - 1]!;
    out += text.slice(at, first);
    spans.push([out.length, out.length + QUOTED_MARKER.length]);
    out += QUOTED_MARKER;
    at = last + (text.codePointAt(last)! > 0xffff ? 2 : 1);
    rewritten += 1;
  }
  return { text: out + text.slice(at), rewritten, spans };
}

/**
 * A name or path from the workspace or a server, made safe to print on a line AMC writes: no line breaks or control or
 * invisible characters, no `[`, `]` or `;` (which could fake a header field), no marker, at most 240 characters.
 */
export function cleanLabel(label: string): string {
  const flat = label.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029\p{Cf}[\];]/gu, "?");
  const clean = neutraliseAmcMarkers(flat).text;
  return clean.length > 240 ? `${clean.slice(0, 239)}\u2026` : clean;
}

/** Place `text` inside AMC's fence. `source` names where it came from; `note` says how to read it. */
export function fenceUntrusted(source: string, note: string, text: string, fence: string = sha256Hex(text).slice(0, 12)): string {
  const label = cleanLabel(source);
  const body = neutraliseAmcMarkers(text);
  const tail = body.rewritten === 0 ? "" : `; ${body.rewritten} marker${body.rewritten === 1 ? "" : "s"} in the text rewritten as ${QUOTED_MARKER}`;
  return `[amc: ${label} ${fence}; ${note}; it ends only at AMC's closing line with id ${fence}]\n${body.text}\n[amc: end of ${label} ${fence}${tail}]`;
}
