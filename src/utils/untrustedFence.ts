/**
 * AMC's one delimiter for text that comes from outside the person and the signed configuration (HP-20): a tool's added
 * context, an MCP tool's result or description, a skill body, a workspace instruction file.
 *
 *   [amc: <source> <fence>; <note>]
 *   <text>
 *   [amc: end of <source> <fence>]
 *
 * AMC writes both lines, so the text cannot claim to come from the person or from AMC. The text cannot end the fence
 * early: every `[amc: end of` inside it (any case, any spacing) is rewritten to `[amc: quoted end of` before it is
 * placed, and the closing line then says how many were rewritten, so a reader knows the text differs from its source's
 * bytes there. The fence id is the text's own digest unless the caller passes one, so the same text always renders to
 * the same bytes (context is rebuilt every step and a changed byte would defeat the provider's prompt cache); the
 * rewrite, not the id, is what keeps the fence closed.
 */
import { sha256Hex } from "./hash.js";

const CLOSING = /\[\s*amc\s*:\s*end\s+of/gi;

/** Place `text` inside AMC's fence. `source` names where it came from; `note` says how to read it. */
export function fenceUntrusted(source: string, note: string, text: string, fence: string = sha256Hex(text).slice(0, 12)): string {
  // A label may carry a file name: no line break, control character or bracket may reach the delimiter lines.
  source = source.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029[\]]/g, "?");
  let rewritten = 0;
  const body = text.replace(CLOSING, () => { rewritten += 1; return "[amc: quoted end of"; });
  const tail = rewritten === 0 ? "" : `; ${rewritten} closing marker${rewritten === 1 ? "" : "s"} in the text rewritten`;
  return `[amc: ${source} ${fence}; ${note}]\n${body}\n[amc: end of ${source} ${fence}${tail}]`;
}
