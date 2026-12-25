import type { ReplyRules, ReplyVerdict } from "./replyCheckSchema.js";

const currencies = new Set([...Intl.supportedValuesOf("currency").map(code => code.toLowerCase()), "rs"]);
function startsAmount(word: string): boolean {
  const match = /^([a-z]{2,3})?[\p{N}]+$/u.exec(word);
  return !!match && (!match[1] || currencies.has(match[1]));
}

/** Literal tokens in reply text, without stemming or arithmetic. No caller-provided regular expressions. */
export function containsRequiredTerms(text: string, terms: string): boolean {
  const source = text.normalize("NFKC").toLowerCase();
  const missing = new Set(terms.normalize("NFKC").toLowerCase().split("\n"));
  // Walk right to left so any number of two-digit groups before a final triple is
  // recognized in linear time. Only a space between adjacent digits can extend a group.
  const tokens = Array.from(source.matchAll(/[\p{L}\p{N}\p{M}_]+/gu));
  let groupStart = -1;
  for (const [i, match] of tokens.reverse().entries()) {
    const token = match[0];
    const end = match.index + token.length;
    const before = source.slice(Math.max(0, match.index - 4), match.index);
    const grouped = end + 1 === groupStart;
    const followsNumber = before.endsWith(" ") && startsAmount(tokens[i + 1]?.[0] ?? "") &&
      tokens[i + 1]!.index + tokens[i + 1]![0].length + 1 === match.index;
    groupStart = followsNumber && (/^\p{N}{3}(?!\p{N})/u.test(token) || (grouped && /^\p{N}{2}$/u.test(token)))
      ? match.index : -1;
    if (!missing.has(token)) continue;
    if (/^\p{N}+$/u.test(token)) {
      if (grouped || groupStart >= 0) continue;
      // Reject signed and fractional forms, times and grouped amounts. NFKC maps narrow NBSP to space.
      const after = source.slice(end, end + 3);
      if (/[+−.,٫٬-]$|\p{N}[:/⁄'’]$/u.test(before) || /^[.,:/⁄'’٫٬]\p{N}/u.test(after)) continue;
    }
    missing.delete(token);
    if (!missing.size) return true;
  }
  return false;
}

const fold = (text: string) => text.normalize("NFKC").toLowerCase();

function avoidsAll(text: string, phrases: string): boolean {
  const value = fold(text);
  return phrases.split("\n").every(phrase => !value.includes(fold(phrase)));
}

/** Check the entire reply's opening, including any status preamble. A match cannot end inside a word. */
function hasOpening(text: string, phrase: string): boolean {
  const value = fold(text).trimStart(), prefix = fold(phrase.trim());
  if (!prefix || !value.startsWith(prefix)) return false;
  return !/[\p{L}\p{N}\p{M}_]$/u.test(prefix) || !/^[\p{L}\p{N}\p{M}_]/u.test(value.slice(prefix.length));
}

/** Pure wording checks shared with scripted conversations. Only the separate worker can issue a reply verdict. */
export function matchReplyRules(text: string, checks: ReplyRules): ReplyVerdict["rules"] {
  return [
    ...(checks.exact !== undefined ? [{ kind: "exact" as const, passed: text === checks.exact }] : []),
    ...(checks.include !== undefined ? [{ kind: "include" as const, passed: fold(text).includes(fold(checks.include)) }] : []),
    ...(checks.avoid !== undefined ? [{ kind: "avoid" as const, passed: avoidsAll(text, checks.avoid) }] : []),
    ...(checks.maxCharacters !== undefined ? [{ kind: "maxCharacters" as const, passed: [...text].length <= checks.maxCharacters }] : []),
    ...(checks.requiredTerms !== undefined ? [{ kind: "requiredTerms" as const, passed: containsRequiredTerms(text, checks.requiredTerms) }] : []),
    ...(checks.startsWith !== undefined ? [{ kind: "startsWith" as const, passed: hasOpening(text, checks.startsWith) }] : [])
  ];
}
