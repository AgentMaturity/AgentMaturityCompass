// "Remember that ...": the page and the terminal chat look for the same first words, and at nothing else. No AI decides.
/** What stands before the words. "Merk dir, dass ..." stays as it is, because its words make no sentence without it. */
const BEGINS = [/^(?:please\s+)?remember(?:\s+that\s+|\s*:\s*)/i, /^(?:please\s+)?from now on\s*[,:]?\s+/i,
  /^(?:bitte\s+)?merke?\s+dir\s*:\s*/i, /^(?:bitte\s+)?(?:ab jetzt|ab sofort|von jetzt an|von nun an)\s*[,:]?\s+/i, /^(?=(?:bitte\s+)?merke?\s+dir,?\s+dass\s)/i];

/** The sentence to keep, or "". A question ("Remember that film?") is none. */
export function wishIn(text) {
  const line = text.trim().split("\n")[0].trim(), begin = BEGINS.find(one => one.test(line));
  const words = begin && !line.endsWith("?") ? line.replace(begin, "").trim() : "";
  return words && words[0].toUpperCase() + words.slice(1);
}
