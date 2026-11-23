/**
 * HP-13: where an edit's find text sits in a file when it is not there byte for byte.
 *
 * Models send text that differs from the file only in ways they cannot see. When the exact search finds nothing, the
 * file and the find text are both read through a fixed list of canonical forms, each one adding to the one before, from
 * the change that alters least to the one that alters most:
 *
 *   final-newline        the file's last line has no newline; the find text ends with one
 *   line-endings         CRLF or CR read as LF
 *   trailing-whitespace  spaces and tabs before a line end ignored
 *   unicode-nfc          composed and decomposed accents read alike (NFC)
 *   unicode-spaces       no-break and other Unicode spaces read as a space
 *   quotes               curly quotes read as straight ones
 *   indentation          a tab in a line's indentation read as spaces to the next multiple of four columns
 *
 * Why this order: a missing final newline and a line ending never change what a line says; trailing whitespace is
 * invisible and means nothing in nearly every language; NFC changes no character a person sees; a Unicode space looks
 * like a space but is a different character; quotes are visible glyphs inside strings; indentation is meaning in Python
 * and YAML, and the tab width is an assumption, so it comes last.
 *
 * The first form with any match decides. One match is used; two or more are refused, never guessed, and no wider form
 * is tried. The match must start and end on whole characters of the file (never inside a CRLF pair, a tab's columns or
 * an accent sequence), and is mapped back to the file's own bytes: only that region is replaced. The replacement keeps
 * the file's style: its line endings, no final newline when the file had none, and tabs where the region indents with
 * tabs (refused when that cannot be done exactly).
 */
export const CANONICAL_FORMS = [
  "final-newline", "line-endings", "trailing-whitespace", "unicode-nfc", "unicode-spaces", "quotes", "indentation"
] as const;
export type CanonicalForm = typeof CANONICAL_FORMS[number];

const LEVEL = Object.fromEntries(CANONICAL_FORMS.map((form, index) => [form, index])) as Record<CanonicalForm, number>;
const TAB_WIDTH = 4;
const QUOTES: Readonly<Record<string, string>> = {
  "\u2018": "'", "\u2019": "'", "\u201a": "'", "\u201b": "'", "\u201c": "\"", "\u201d": "\"", "\u201e": "\"", "\u201f": "\""
};
/**
 * Past these sizes only the exact search runs, and a refusal carries no hint. One call (all its edits) may read at
 * most MAX_CANONICAL_WORK characters through forms; past it the search stops and says so. A form that would change
 * nothing in either text (no CR, no tab, no non-ASCII character, ...) is skipped, so most code files cost one or two views.
 * ponytail: linear views at about 0.1 µs a character, measured on an M-series Mac; a rolling hash if larger files need it.
 */
export const MAX_CANONICAL_FILE_CHARS = 1_000_000;
export const MAX_CANONICAL_FIND_CHARS = 100_000;
const MAX_CANONICAL_WORK = 8_000_000;

/** The canonical-search work one call may still spend, shared by its edits. */
export interface CanonicalBudget { left: number }
export const canonicalBudget = (): CanonicalBudget => ({ left: MAX_CANONICAL_WORK });

const NON_ASCII = /[^\x00-\x7f]/;
/** Whether reading through `form` can differ from the form before it, for either text. Skipping is then exact. */
function changesSomething(form: CanonicalForm, text: string, find: string): boolean {
  const either = (pattern: RegExp): boolean => pattern.test(text) || pattern.test(find);
  switch (form) {
    case "final-newline": return text.length > 0 && !/[\r\n]$/.test(text);
    case "line-endings": return either(/\r/);
    case "trailing-whitespace": return either(/[ \t](?:\r|\n)/) || /[ \t]$/.test(text);
    case "indentation": return either(/\t/);
    default: return either(NON_ASCII);
  }
}

/** A text read through one form: each code unit of `text` with the original range it came from. */
interface View { readonly text: string; readonly start: readonly number[]; readonly end: readonly number[] }

/** A line's text with curly quotes read as straight ones. */
export const straightQuotes = (text: string): string => text.replace(/[\u2018-\u201f]/g, (quote) => QUOTES[quote] ?? quote);
const isMark = (char: string): boolean => /\p{M}/u.test(char);
const isUnicodeSpace = (char: string): boolean => /\p{Zs}/u.test(char);

function charAt(text: string, at: number): string {
  const code = text.charCodeAt(at);
  return code >= 0xd800 && code <= 0xdbff && at + 1 < text.length ? text.slice(at, at + 2) : text[at]!;
}

/** `text` read through the forms up to `level`. `fileEnd`: strip trailing whitespace at the very end and add the missing final newline. */
function view(text: string, level: number, fileEnd: boolean): View {
  const out: string[] = [], start: number[] = [], end: number[] = [];
  const emit = (piece: string, from: number, to: number): void => {
    for (let index = 0; index < piece.length; index++) { out.push(piece[index]!); start.push(from); end.push(to); }
  };
  const trailing = (char: string): boolean => char === " " || char === "\t" || (level >= LEVEL["unicode-spaces"] && isUnicodeSpace(char));
  for (let line = 0; line < text.length;) {
    let stop = line;
    while (stop < text.length && text[stop] !== "\n" && text[stop] !== "\r") stop++;
    const next = text[stop] === "\r" && text[stop + 1] === "\n" ? stop + 2 : Math.min(stop + 1, text.length);
    let contentEnd = stop;
    // The find text's own last line keeps its trailing spaces: stripping them would let "x = 1 " match "x = 10".
    if (level >= LEVEL["trailing-whitespace"] && (next > stop || fileEnd)) while (contentEnd > line && trailing(text[contentEnd - 1]!)) contentEnd--;
    let at = line;
    if (level >= LEVEL.indentation) {
      for (let column = 0; at < contentEnd && (text[at] === " " || text[at] === "\t"); at++) {
        const width = text[at] === "\t" ? TAB_WIDTH - (column % TAB_WIDTH) : 1;
        emit(" ".repeat(width), at, at + 1);
        column += width;
      }
    }
    while (at < contentEnd) {
      let to = at + charAt(text, at).length;
      if (level >= LEVEL["unicode-nfc"]) while (to < contentEnd && isMark(charAt(text, to))) to += charAt(text, to).length;
      let piece = text.slice(at, to);
      if (level >= LEVEL["unicode-nfc"]) piece = piece.normalize("NFC");
      if (level >= LEVEL["unicode-spaces"]) piece = piece.replace(/\p{Zs}/gu, " ");
      if (level >= LEVEL.quotes) piece = straightQuotes(piece);
      emit(piece, at, to);
      at = to;
    }
    if (next > stop) {
      if (level >= LEVEL["line-endings"]) emit("\n", stop, next);
      else for (let index = stop; index < next; index++) emit(text[index]!, index, index + 1);
    }
    line = next;
  }
  if (fileEnd && text.length > 0 && !/[\r\n]$/.test(text)) emit("\n", text.length, text.length);
  return { text: out.join(""), start, end };
}

export interface CanonicalMatch {
  readonly form: CanonicalForm;
  /** The file's own bytes replaced: `text.slice(start, end)`. */
  readonly start: number;
  readonly end: number;
  /** The match took the file's missing final newline. */
  readonly finalNewline: boolean;
}

type CanonicalSearch =
  | { readonly kind: "match"; readonly match: CanonicalMatch }
  | { readonly kind: "ambiguous"; readonly form: CanonicalForm; readonly count: number }
  | { readonly kind: "none" }
  | { readonly kind: "spent" };

/** Start positions of `find` in the view that begin and end on whole characters of the original. */
function alignedMatches(file: View, find: string): number[] {
  const found: number[] = [];
  const whole = (at: number): boolean => at === 0 || at === file.text.length || file.start[at] !== file.start[at - 1];
  for (let at = file.text.indexOf(find); at !== -1; at = file.text.indexOf(find, at + 1)) {
    if (whole(at) && whole(at + find.length)) found.push(at);
  }
  return found;
}

/** Where `find` sits in `text` under the first canonical form that finds it, used only after the exact search found nothing. */
export function searchCanonical(text: string, find: string, budget: CanonicalBudget = canonicalBudget()): CanonicalSearch {
  // A find that is nothing but whitespace (line ends included) could only ever land on whitespace it cannot name.
  if (text.length > MAX_CANONICAL_FILE_CHARS || find.length > MAX_CANONICAL_FIND_CHARS || find.trim() === "") return { kind: "none" };
  for (const form of CANONICAL_FORMS) {
    if (!changesSomething(form, text, find)) continue;
    budget.left -= text.length + find.length;
    if (budget.left < 0) return { kind: "spent" };
    const level = LEVEL[form];
    const sought = view(find, level, false).text;
    if (sought.length === 0) continue;
    const file = view(text, level, true);
    const found = alignedMatches(file, sought);
    if (found.length > 1) return { kind: "ambiguous", form, count: found.length };
    if (found.length === 1) {
      const at = found[0]!, last = at + sought.length - 1;
      return { kind: "match", match: { form, start: file.start[at]!, end: file.end[last]!, finalNewline: file.start[last] === text.length } };
    }
  }
  return { kind: "none" };
}

export class StyleError extends Error {
  override readonly name = "StyleError";
}

/** The line ending the file uses most (CRLF, LF or a lone CR); LF when it has none. */
function dominantLineEnding(text: string): "\n" | "\r\n" | "\r" {
  let crlf = 0, lf = 0, cr = 0;
  for (const ending of text.match(/\r\n|\n|\r/g) ?? []) if (ending === "\r\n") crlf++; else if (ending === "\n") lf++; else cr++;
  return crlf > lf && crlf >= cr ? "\r\n" : cr > lf && cr > crlf ? "\r" : "\n";
}

/** Leading whitespace widths of each line in `text`, by tab style: "tabs", "spaces", or "mixed". */
function indentStyle(lines: readonly string[]): "tabs" | "spaces" | "none" | "mixed" {
  let tabs = false, spaces = false;
  for (const line of lines) {
    const lead = /^[ \t]*/.exec(line)![0];
    if (lead.includes("\t") && lead.includes(" ")) return "mixed";
    tabs ||= lead.includes("\t");
    spaces ||= lead.includes(" ");
  }
  return tabs && spaces ? "mixed" : tabs ? "tabs" : spaces ? "spaces" : "none";
}

function reindent(line: string, style: "tabs" | "spaces"): string {
  const lead = /^[ \t]*/.exec(line)![0];
  let columns = 0;
  for (const char of lead) columns = char === "\t" ? columns + TAB_WIDTH - (columns % TAB_WIDTH) : columns + 1;
  if (style === "spaces") return " ".repeat(columns) + line.slice(lead.length);
  if (columns % TAB_WIDTH !== 0) throw new StyleError(`the file indents this region with tabs, and a line of your replacement is indented ${columns} columns, which is not a whole number of tabs; send the replacement with tabs`);
  return "\t".repeat(columns / TAB_WIDTH) + line.slice(lead.length);
}

/** A text's lines and the endings between them (one fewer ending than lines). */
function lines(text: string): { readonly lines: string[]; readonly ends: string[] } {
  const parts = text.split(/(\r\n|\n|\r)/);
  return { lines: parts.filter((_, index) => index % 2 === 0), ends: parts.filter((_, index) => index % 2 === 1) };
}

/** The replacement for a canonical match, and whether a line ending the model wrote with a CR was written another way. */
export interface StyledReplacement { readonly text: string; readonly lineEndingsChanged: boolean }

/**
 * `replace` in the matched region's own style. Lines at the start and end that the model left as it found them (`find`
 * and `replace` agree) keep the file's bytes: their trailing spaces, no-break spaces, quotes and line endings. Lines in
 * between are the model's, joined with the file's dominant line ending, and for an indentation match re-indented in the
 * region's tabs or spaces. Throws StyleError when that cannot be done exactly, or when an indentation match starts inside
 * a line's indentation (a deeper block than the model sent).
 */
export function styledReplacement(text: string, match: CanonicalMatch, find: string, replace: string): StyledReplacement {
  const lineStart = Math.max(text.lastIndexOf("\n", match.start - 1), text.lastIndexOf("\r", match.start - 1)) + 1;
  const before = text.slice(lineStart, match.start);
  if (match.form === "indentation" && before.length > 0 && before.trim() === "") {
    throw new StyleError("it starts inside a line's indentation, so it would land on a deeper block than the text you sent; send the line's whole indentation");
  }
  const region = lines(match.finalNewline ? `${text.slice(match.start, match.end)}\n` : text.slice(match.start, match.end));
  const sent = lines(find), next = lines(replace), eol = dominantLineEnding(text);
  if (match.finalNewline) region.ends[region.ends.length - 1] = "";
  // Without one region line per find line there is nothing to keep line by line: every line is the model's.
  const pairs = region.lines.length === sent.lines.length;
  let head = 0, tail = 0;
  while (pairs && head < sent.lines.length && head < next.lines.length && sent.lines[head] === next.lines[head]) head++;
  while (pairs && tail < sent.lines.length - head && tail < next.lines.length - head
    && sent.lines[sent.lines.length - 1 - tail] === next.lines[next.lines.length - 1 - tail]) tail++;
  const style = match.form === "indentation" ? indentStyle(region.lines) : "none";
  if (style === "mixed") throw new StyleError("the matched region mixes tabs and spaces in its indentation, so AMC cannot tell which to use; send the text with the file's own indentation");
  const last = next.lines.length - tail;
  // Each written line, with the region line it keeps (null for the model's own) and its index in `replace`.
  const out = [
    ...region.lines.slice(0, head).map((line, index) => ({ line, kept: index, sentAt: index })),
    ...next.lines.slice(head, last).map((line, index) => ({ kept: null, sentAt: head + index,
      line: style === "none" || (head + index === 0 && before.length > 0) ? line : reindent(line, style) })),
    ...region.lines.slice(region.lines.length - tail).map((line, index) => ({ line, kept: region.lines.length - tail + index, sentAt: last + index }))
  ];
  let lineEndingsChanged = false;
  const parts: string[] = [];
  out.forEach((entry, index) => {
    if (index > 0) {
      const previous = out[index - 1]!;
      // Between two kept lines, or next to one, the file's own ending; between two of the model's lines, the dominant one.
      const chosen = previous.kept !== null && (entry.kept === null || entry.kept === previous.kept + 1) ? region.ends[previous.kept] ?? eol
        : entry.kept !== null ? region.ends[entry.kept - 1] ?? eol : eol;
      const asSent = next.ends[entry.sentAt - 1];
      if (previous.kept === null || entry.kept === null) lineEndingsChanged ||= asSent !== undefined && asSent.includes("\r") && asSent !== chosen;
      parts.push(chosen);
    }
    parts.push(entry.line);
  });
  const written = parts.join("");
  return { text: match.finalNewline ? written.replace(/(\r\n|\n|\r)$/, "") : written, lineEndingsChanged };
}

/** Plain words for each form, as a model and a person read them. */
export const FORM_WORDS: Readonly<Record<CanonicalForm, string>> = {
  "final-newline": "when the file's missing final newline is allowed for",
  "line-endings": "when line endings are ignored",
  "trailing-whitespace": "when trailing whitespace is ignored",
  "unicode-nfc": "when accents are compared in one Unicode form",
  "unicode-spaces": "when Unicode spaces are read as spaces",
  quotes: "when curly quotes are read as straight ones",
  indentation: "when a tab is read as four spaces of indentation"
};
