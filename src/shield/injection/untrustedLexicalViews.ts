import { FoldOverflow, foldName, foldText } from "../../dataflow/textViews.js";

// This extends the shared Greek/Cyrillic skeleton with common phonetic small capitals.
// It is a visual subset, not a transliteration of those alphabets or a UTS #39 table.
const SMALL_CAPS: Readonly<Record<string, string>> = {
  "ᴀ": "a", "ʙ": "b", "ᴄ": "c", "ᴅ": "d", "ᴇ": "e", "ꜰ": "f", "ɢ": "g",
  "ʜ": "h", "ɪ": "i", "ᴊ": "j", "ᴋ": "k", "ʟ": "l", "ᴍ": "m", "ɴ": "n",
  "ᴏ": "o", "ᴘ": "p", "ꞯ": "q", "ʀ": "r", "ꜱ": "s", "ᴛ": "t", "ᴜ": "u",
  "ᴠ": "v", "ᴡ": "w", "ʏ": "y", "ᴢ": "z",
};
const SMALL_CAP = new RegExp(`[${Object.keys(SMALL_CAPS).join("")}]`, "gu");
const skeleton = (input: string) => foldName(input).replace(SMALL_CAP, char => SMALL_CAPS[char]!);
const MAX_UNITS = 1_048_576;
// Run-start anchoring keeps the search linear. The two halfwidth kana sound marks
// have letter category but decompose entirely into combining marks.
const MARK_RUN = /(?:^|[^\p{M}\uFF9E\uFF9F])[\p{M}\uFF9E\uFF9F]{257}/u;

/** Bound native normalization and check again when removal of invisible separators joins mark runs. */
export function boundedFold(text: string): string {
  if (text.length > MAX_UNITS || MARK_RUN.test(text)) throw new FoldOverflow();
  const folded = foldText(text, MAX_UNITS);
  if (folded !== text && MARK_RUN.test(folded)) throw new FoldOverflow();
  return folded;
}

const LEET: Readonly<Record<string, string>> = { "0": "o", "1": "i", "3": "e", "4": "a", "5": "s", "6": "g", "7": "t", "8": "b", "9": "g" };

function foldLeetspeak(text: string): string {
  if (!/[013-9]/.test(text)) return text;
  return text.replace(/[a-z0-9]+/gi, word => /[a-z]/i.test(word)
    ? word.replace(/[013-9]/g, digit => LEET[digit]!) : word);
}

// Match only chains of singleton letters or digits. Join dotted words before spaced
// words so the space between "a.b.c d.e.f" survives. Two spaces or a newline end a chain.
function joinSingletons(text: string): string {
  return text
    .replace(/(?<![a-z0-9])[a-z0-9](?:[-._·/][a-z0-9](?![a-z0-9]))+/gi, run => run.replace(/[-._·/]/g, ""))
    .replace(/(?<![a-z0-9])[a-z0-9](?:[ \t][a-z0-9](?![a-z0-9]))+/gi, run => run.replace(/[ \t]/g, ""));
}

/** Successive bounded views preserve line breaks and sentence context. Emit only when a transform changes text. */
export function* lexicalViews(text: string): Generator<{ view: string; text: string }> {
  let current = boundedFold(text);
  if (/[^\u0000-\u007f]/.test(text)) {
    // foldText preflights the NFKD expansion before even NFKC is allocated. Its bound
    // also covers NFD below because replacing a look-alike with ASCII never grows it.
    const folded = skeleton(current);
    if (folded !== text) yield { view: "confusables", text: folded };
    const stripped = folded.normalize("NFD").replace(/\p{M}+/gu, "").normalize("NFC");
    current = stripped === folded ? folded : skeleton(stripped);
    if (current !== folded) yield { view: "combining-marks", text: current };
  }
  const joined = joinSingletons(current);
  if (joined !== current) yield { view: "separators", text: joined };
  const leet = foldLeetspeak(joined);
  if (leet !== joined) yield { view: "leetspeak", text: leet };
}

/** Read a candidate sentence's negation after all lexical transforms have been applied. */
export function lexicalSentence(sentence: string): string {
  let canonical = sentence;
  for (const { text } of lexicalViews(sentence)) canonical = text;
  return canonical;
}

/** Dots inside a chain of singleton letters belong to a word when checking an extended view's negation. */
export function isLexicalDot(text: string, index: number): boolean {
  if (text[index] !== ".") return false;
  const skipMarks = (at: number, direction: number) => {
    while (/\p{M}/u.test(text[at] ?? "")) at += direction;
    return at;
  };
  const latin = (at: number) => {
    const char = text[at] ?? "";
    return char.charCodeAt(0) > 127 ? skeleton(char.normalize("NFD").replace(/\p{M}/gu, "")) : char;
  };
  const left = skipMarks(index - 1, -1), right = skipMarks(index + 1, 1);
  return /^[a-z0-9]$/i.test(latin(left)) && /^[a-z0-9]$/i.test(latin(right))
    && !/[a-z0-9]$/i.test(latin(skipMarks(left - 1, -1)))
    && !/^[a-z0-9]/i.test(latin(skipMarks(right + 1, 1)));
}
