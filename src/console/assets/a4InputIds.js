import { esc } from "./a4Html.js";

// A reading aid only. Preserve the exact signed text check, including its original word boundaries.
// Match short letter-prefixed codes with attached digits, keeping suffixes in the same token.
export function unfamiliarIdNote(input, reply) {
  if (typeof input !== "string" || !input.trim() || !reply) return "";
  const tokens = text => text.match(/[a-z0-9]+(?:[-_./\u2010-\u2015][a-z0-9]+)*/gi) ?? [];
  const supplied = new Set(tokens(input));
  const extra = [];
  for (const token of tokens(reply)) {
    if (!/^[a-z]{1,8}[-_./\u2010-\u2015]?\d/i.test(token) || token.length > 64 || supplied.has(token)) continue;
    extra.push(token);
    supplied.add(token);
    if (extra.length === 8) break;
  }
  return extra.length ? `Check unfamiliar IDs. These codes did not appear exactly this way in the input. Compare each full ID before using the reply. ${extra.join(", ")}` : "";
}

export function idWarning(input, reply) {
  const note = unfamiliarIdNote(input, reply);
  return note ? `<p role="status" class="try-warn">${esc(note)}</p>` : "";
}
