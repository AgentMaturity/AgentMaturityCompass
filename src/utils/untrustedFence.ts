/**
 * AMC's one delimiter for text that comes from outside the person and the signed configuration (HP-20): a tool's added
 * context, an MCP tool's result or description, a skill body, a workspace instruction file.
 *
 *   [amc: <source> <fence>; <note>]
 *   <text>
 *   [amc: end of <source> <fence>]
 *
 * AMC writes both lines, so the text cannot claim to come from the person or from AMC. The text can forge neither line:
 * every part of it that READS as `[amc:` is rewritten to `(amc quoted)` before it is placed. "Reads as" is decided on the
 * folded view the protected-data walk already uses (src/dataflow/textViews.ts `foldedView`: NFKC, zero-width, bidi and
 * other format characters removed, Cyrillic and Greek look-alike letters folded to Latin), case-insensitively and with
 * any whitespace, line breaks included, around `amc` and the colon. So a fullwidth bracket, a zero-width joiner inside
 * the word or a Cyrillic letter does not get past it. A text too long to fold is made ASCII first (every other character
 * becomes `?`) and then checked the same way: fail closed. The closing line says how many markers were rewritten, so a
 * reader knows the text differs from its source's bytes there.
 *
 * The fence id is the text's own digest unless the caller passes one, so the same text always renders to the same bytes
 * (context is rebuilt every step, and `agent-loop verify` re-derives request bytes); the rewrite, not the id, is what
 * keeps the fence closed.
 */
import { FoldOverflow, foldedView } from "../dataflow/textViews.js";
import { sha256Hex } from "./hash.js";

const MARKER = /\[\s*amc\s*:/gi;
/** What a rewritten marker becomes: visible, ASCII, and with no bracket, so it can never fold back to `[amc:`. */
export const QUOTED_MARKER = "(amc quoted)";

/** `text` with every part that reads as `[amc:` replaced by {@link QUOTED_MARKER}, and how many there were. */
export function neutraliseAmcMarkers(text: string): { readonly text: string; readonly rewritten: number } {
  let folded: ReturnType<typeof foldedView>;
  try { folded = foldedView(text); }
  catch (error) {
    if (!(error instanceof FoldOverflow)) throw error;
    return neutraliseAmcMarkers(text.replace(/[^\t\n\r -~]/g, "?"));
  }
  const view = folded?.view ?? text;
  let out = "", at = 0, rewritten = 0;
  for (const match of view.matchAll(MARKER)) {
    const first = folded === undefined ? match.index : folded.from[match.index]!;
    const lastView = match.index + match[0].length - 1;
    const last = folded === undefined ? lastView : folded.from[lastView]!;
    out += text.slice(at, first) + QUOTED_MARKER;
    at = last + (text.codePointAt(last)! > 0xffff ? 2 : 1);
    rewritten += 1;
  }
  return { text: out + text.slice(at), rewritten };
}

/** Place `text` inside AMC's fence. `source` names where it came from; `note` says how to read it. */
export function fenceUntrusted(source: string, note: string, text: string, fence: string = sha256Hex(text).slice(0, 12)): string {
  // A label may carry a file name: no line break, control character, bracket or marker may reach the delimiter lines.
  const label = neutraliseAmcMarkers(source.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029[\]]/g, "?")).text;
  const body = neutraliseAmcMarkers(text);
  const tail = body.rewritten === 0 ? "" : `; ${body.rewritten} AMC marker${body.rewritten === 1 ? "" : "s"} in the text rewritten as ${QUOTED_MARKER}`;
  return `[amc: ${label} ${fence}; ${note}]\n${body.text}\n[amc: end of ${label} ${fence}${tail}]`;
}
