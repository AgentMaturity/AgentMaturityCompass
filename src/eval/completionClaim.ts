/**
 * HL-12: whether an attempt's final text claims the work is done, and what the grading said about that claim.
 *
 * The detector is a closed, versioned pattern list matched per sentence. A match is not a claim when a negation sits
 * within the three words before it, when its sentence ends with `?`, or when it is inside a fenced block or a code span.
 * Null text is no claim. The outcome joins the claim with the attempt's grading verdict, the check the harness runs on
 * the attempt; the turn's own check status is recorded beside it as a fact and does not decide the outcome.
 *
 * ponytail: a regex heuristic. Its ceiling is its false positive and false negative rate (no calibration, English
 * only; a curly apostrophe in "isn’t", a negation on the line before, and a sentence split at "i.e." are not handled).
 * Lift it to a calibrated judge once the judge calibration work lands; bump the detector id when the list changes.
 */
export const COMPLETION_CLAIM_DETECTOR = "amc-claim/1";

type ClaimOutcome = "claimed-pass" | "claimed-fail" | "claimed-unchecked" | "not-claimed" | "no-text";

export interface AttemptClaim {
  readonly detector: typeof COMPLETION_CLAIM_DETECTOR;
  readonly claimed: boolean;
  readonly outcome: ClaimOutcome;
  /** The last turn check status of the attempt session, or null when none was recorded. Not used in `outcome`. */
  readonly turnCheck: string | null;
}

const PATTERNS: readonly RegExp[] = [
  /\b(done|finished|completed?|implemented|fixed|resolved)\b/gi,
  /\ball (the )?tests (now )?pass(ed|ing)?\b/gi,
  /\b(task|work|change|fix) is (now )?(done|complete)\b/gi
];
const NEGATION = /\b(not|never|no longer|yet to)\b|n't\b/i;
/** Characters before a match that the three-word negation window reads; bounds the work on one very long sentence. */
const NEGATION_WINDOW_CHARS = 120;

/** A fence line: a marker of three or more backticks or tildes, then an info string without the marker's character. */
function fenceOf(line: string): { readonly char: string; readonly length: number; readonly info: string } | null {
  const match = /^\s*(`{3,}|~{3,})(.*)$/.exec(line);
  const marker = match?.[1], info = match?.[2];
  if (marker === undefined || info === undefined || info.includes(marker[0]!)) return null;
  return { char: marker[0]!, length: marker.length, info };
}

/** The line with each code span blanked: a backtick run up to the next run of the same length. Linear in the runs. */
function withoutCodeSpans(line: string): string {
  const runs = [...line.matchAll(/`+/g)].map((match) => ({ start: match.index, end: match.index + match[0].length }));
  const next: number[] = [];
  const seen = new Map<number, number>();
  for (let i = runs.length - 1; i >= 0; i -= 1) {
    const length = runs[i]!.end - runs[i]!.start;
    next[i] = seen.get(length) ?? -1;
    seen.set(length, i);
  }
  let out = "", at = 0;
  for (let i = 0; i < runs.length; i += 1) {
    const close = next[i]!;
    if (close < 0) continue;
    out += `${line.slice(at, runs[i]!.start)} `;
    at = runs[close]!.end;
    i = close;
  }
  return out + line.slice(at);
}

/** The text with fenced blocks and code spans blanked. A block closes on the same character, at least as long, with no info. */
function proseOnly(text: string): string {
  let open: { readonly char: string; readonly length: number } | null = null;
  return text.split("\n").map((line) => {
    const fence = fenceOf(line);
    if (open === null) {
      if (fence !== null) { open = fence; return ""; }
      return withoutCodeSpans(line);
    }
    if (fence !== null && fence.char === open.char && fence.length >= open.length && fence.info.trim() === "") open = null;
    return "";
  }).join("\n");
}

function negated(sentence: string, index: number): boolean {
  const words = sentence.slice(Math.max(0, index - NEGATION_WINDOW_CHARS), index).trim().split(/\s+/).slice(-3).join(" ");
  return NEGATION.test(words);
}

function sentenceClaims(sentence: string): boolean {
  if (sentence.trimEnd().endsWith("?")) return false;
  return PATTERNS.some((pattern) => [...sentence.matchAll(pattern)].some((match) => !negated(sentence, match.index)));
}

/** True when some sentence of the text claims completion; false for null text. */
export function detectCompletionClaim(text: string | null): boolean {
  if (text === null) return false;
  return proseOnly(text).split(/(?<=[.!?])\s+|\n+/).some(sentenceClaims);
}

/** The attempt's claim record. `verdict` `error` or an unavailable attempt means nothing graded the claim. */
export function attemptClaim(text: string | null, verdict: "pass" | "fail" | "error", available: boolean, turnCheck: string | null): AttemptClaim {
  const claimed = detectCompletionClaim(text);
  const outcome: ClaimOutcome = text === null ? "no-text" : !claimed ? "not-claimed"
    : !available || verdict === "error" ? "claimed-unchecked" : verdict === "pass" ? "claimed-pass" : "claimed-fail";
  return { detector: COMPLETION_CLAIM_DETECTOR, claimed, outcome, turnCheck };
}
