/**
 * HL-34 / HL-44: AMC's one rule for "this quote occurs in that text". Whitespace runs on both sides become one space and
 * the quote's ends are trimmed; everything else must match exactly (case, punctuation, characters). A reviewer's finding
 * and a judge's evidence line are both checked with it, against the text the model was shown.
 */

/** The text with every whitespace run as one space, and for each character of that view its offset in the text. */
function collapsed(text: string): { view: string; from: number[] } {
  let view = "";
  const from: number[] = [];
  for (const match of text.matchAll(/\s+|\S+/g)) {
    if (/^\s/.test(match[0])) { view += " "; from.push(match.index); continue; }
    view += match[0];
    for (let index = 0; index < match[0].length; index += 1) from.push(match.index + index);
  }
  return { view, from };
}

/** Every place the quote occurs in `text`, as `[start, end)` offsets into `text`, in order; none for an empty quote. */
export function quoteSpans(text: string, quote: string): Array<readonly [number, number]> {
  const needle = quote.replace(/\s+/g, " ").trim();
  if (needle.length === 0) return [];
  const { view, from } = collapsed(text);
  const spans: Array<readonly [number, number]> = [];
  for (let at = view.indexOf(needle); at >= 0; at = view.indexOf(needle, at + 1)) spans.push([from[at]!, from[at + needle.length - 1]! + 1]);
  return spans;
}

/** Where the quote starts in `text` (an offset into `text`), or -1 when it does not occur or is empty. */
export function findQuote(text: string, quote: string): number {
  return quoteSpans(text, quote)[0]?.[0] ?? -1;
}

/** findQuote for many quotes in one text: the text is collapsed once, and each lookup stops at the first occurrence. */
export function quoteFinder(text: string): (quote: string) => number {
  const { view, from } = collapsed(text);
  return (quote) => {
    const needle = quote.replace(/\s+/g, " ").trim();
    const at = needle.length === 0 ? -1 : view.indexOf(needle);
    return at < 0 ? -1 : from[at]!;
  };
}

/** Whether the quote occurs within line `line` (1-based; `\r\n` and `\n` both end a line) of `text`. */
export function quoteOnLine(text: string, line: number, quote: string): boolean {
  const lines = text.split(/\r?\n/);
  return Number.isInteger(line) && line >= 1 && line <= lines.length && findQuote(lines[line - 1]!, quote) >= 0;
}
