/** Literal tokens in reply text, without stemming or arithmetic. No caller-provided regular expressions. */
export function containsRequiredTerms(text: string, terms: string): boolean {
  const source = text.normalize("NFKC").toLowerCase();
  const missing = new Set(terms.normalize("NFKC").toLowerCase().split("\n"));
  for (const match of source.matchAll(/[\p{L}\p{N}\p{M}_]+/gu)) {
    const token = match[0];
    if (!missing.has(token)) continue;
    if (/^\p{N}+$/u.test(token)) {
      // Don't turn -10, 2.10, 10:45 or 10,000 into an independent 10.
      const before = source.slice(Math.max(0, match.index - 3), match.index);
      const end = match.index + token.length;
      if (/[+−-]$|\p{N}[.,:/]$/u.test(before) || /^[.,:/]\p{N}/u.test(source.slice(end, end + 3))) continue;
    }
    missing.delete(token);
    if (!missing.size) return true;
  }
  return false;
}
