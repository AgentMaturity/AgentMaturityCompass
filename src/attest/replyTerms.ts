/** Literal tokens in reply text, without stemming or arithmetic. No caller-provided regular expressions. */
export function containsRequiredTerms(text: string, terms: string): boolean {
  const source = text.normalize("NFKC").toLowerCase();
  const missing = new Set(terms.normalize("NFKC").toLowerCase().split("\n"));
  for (const match of source.matchAll(/[\p{L}\p{N}\p{M}_]+/gu)) {
    const token = match[0];
    if (!missing.has(token)) continue;
    if (/^\p{N}+$/u.test(token)) {
      // Reject signed and fractional forms, times and grouped amounts. NFKC maps narrow NBSP to space.
      const before = source.slice(Math.max(0, match.index - 4), match.index);
      const end = match.index + token.length;
      const after = source.slice(end, end + 12);
      if (/[+−.,٫٬-]$|\p{N}[:/⁄'’]$/u.test(before) || /^[.,:/⁄'’٫٬]\p{N}/u.test(after)) continue;
      if (/^ (?:\p{N}{2} )?\p{N}{3}(?!\p{N})/u.test(after) ||
          (/^\p{N}{3}$/u.test(token) && /\p{N} $/u.test(before))) continue;
    }
    missing.delete(token);
    if (!missing.size) return true;
  }
  return false;
}
