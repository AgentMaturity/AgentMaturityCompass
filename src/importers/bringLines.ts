import { identifiersIn, plainLine } from "../you/aboutYouText.js";
import type { BringLine, LineKind, Stays } from "./bringTypes.js";

/**
 * Cuts a text into single lines about a person, each with a guess at what it is about: the answer of another assistant
 * that somebody pasted, or the instructions and notes of another program. It keeps nothing and asks no AI. The person
 * chooses on the page, and only POST /api/v1/about-you/lines keeps a line. It asks the same `identifiersIn`, so a line
 * without a finding here is not refused there for one.
 */
interface CutText { readonly lines: readonly BringLine[]; readonly leftOut: readonly Stays[] }

/** The length of a line About you takes. A longer point is cut between its sentences, never inside one: a sentence that is longer is marked. */
const LINE = 160, MOST_LINES = 200;
/** What `identifiersIn` calls a key or a password. */
const SECRET = "a key or a password";

/** The headings the page asks the other assistant for. A line below one is about that, unless it says something else itself. */
const HEADINGS: readonly (readonly [RegExp, LineKind])[] = [
  [/^(?:how i like answers|things i asked you not to do)\b/i, "answers"], [/^(?:my work and projects|tools i use)\b/i, "work"]
];
const AI = "(?:ChatGPT|Claude|Gemini|Copilot|Codex|Grok|DeepSeek|Mistral|Perplexity|Llama)";
const SAYS: readonly (readonly [RegExp, LineKind])[] = [
  [/\b(?:my name is|call me|i am called|i'm called)\b|^name\s*:/i, "name"],
  // Which AI for what. A line of this kind is for AMC and goes to no AI.
  [new RegExp(String.raw`\b(?:use|ask|prefer)\b.{0,40}\b${AI}\b.{0,20}\bfor\b|\b${AI}\s+(?:writes|checks|reads|translates|does|answers)\s+my\b`, "i"), "tools"],
  [/\b(?:English|German|French|Spanish|Italian|Portuguese|Turkish|Arabic|Hindi|Chinese|languages?)\b/i, "language"]
];
// Bounded, like the address behind a link below, so that no odd text keeps AMC busy.
const UNSURE = /[\s,;–—-]{0,8}\(?\bnot sure\b\)?[.!]?$/i;
const REMARK = /^I(?:'ve| have)? (?:left out|omitted)\b/i;

const sentences = new Intl.Segmenter("en", { granularity: "sentence" });
/** A remark in brackets, such as a date or "not sure", belongs to the sentence before it. */
const cutLong = (point: string): string[] => point.length <= LINE ? [point]
  : [...sentences.segment(point)].map(one => one.segment.trim()).join("\n").replace(/\n(\([^()\n]{1,40}\))(?!\s*\p{Ll})\s*/gu, " $1\n").trim().split("\n");

/** One point without the signs that only shape it: a bullet, a number, bold, a quote, code, the address behind a link. */
const bare = (raw: string): string => raw.replace(/^[\s>]+/, "").replace(/^(?:[-*+•–]|\d{1,3}[.)])\s+(?:\[[ xX]\]\s+)?/, "")
  .replace(/!?\[([^\]]{0,300})\]\([^)]{0,2000}\)/g, "$1").replace(/\*\*|__|`/g, "").trim();
const startsPoint = (raw: string): boolean => /^\s*(?:[-*+•–]|\d{1,3}[.)])\s/.test(raw);
const endsSentence = (point: string): boolean => /[.!?…][)"'”’]*(?:\s*\([^()]{1,40}\))?$/.test(point);

/** What a sentence says it is about, or `otherwise`. */
export const kindOfWords = (text: string, otherwise: LineKind = "work"): LineKind => SAYS.find(([says]) => says.test(text))?.[1] ?? otherwise;

function asLine(point: string, below: LineKind): BringLine {
  const unsure = UNSURE.test(point), text = plainLine(point.replace(UNSURE, "")), holds = identifiersIn(text), shown = holds.includes(SECRET) ? null : text;
  return { kind: kindOfWords(text, below), text: shown, tooLong: shown !== null && shown.length > LINE, holds, unsure };
}

/** The points of a text, each with the kind of its heading. When its lines are `wrapped`, a sentence that goes on in the next line is one point. */
function pointsOf(text: string, first: LineKind, wrapped: boolean): { readonly points: readonly (readonly [string, LineKind])[]; readonly dropped: ReadonlySet<"code" | "links"> } {
  const points: [string, LineKind][] = [], dropped = new Set<"code" | "links">();
  let below = first, fenced = false, open = false;
  for (const raw of text.split(/\r?\n/)) {
    if (/^\s*(?:```|~~~)/.test(raw)) { fenced = !fenced; open = false; dropped.add("code"); continue; }
    const words = bare(raw);
    if (fenced || /^\s*\|/.test(raw)) { open = false; dropped.add("code"); continue; }
    // `@notes/style.md` stands for another file.
    if (/^@\S+$/.test(words)) { open = false; dropped.add("links"); continue; }
    const heading = /^\s*#{1,6}\s+/.test(raw), plain = words.replace(/^#{1,6}\s+/, ""), asked = HEADINGS.find(([known]) => known.test(plain));
    if (asked !== undefined && plain.length < 120) {
      below = asked[1]; open = false;
      const rest = plain.replace(asked[0], "").replace(/^\s*[:.]\s*/, "").trim();
      if (/[\p{L}\p{N}]/u.test(rest)) points.push([rest, below]);
      continue;
    }
    // Nothing to keep: an empty line, a line of signs, a heading, or "Some words:" before a list.
    if (heading || !/[\p{L}\p{N}]/u.test(plain) || /^[^.]{1,60}:$/.test(plain)) { open = false; continue; }
    const last = points.at(-1);
    if (wrapped && open && last !== undefined && !startsPoint(raw) && !endsSentence(last[0])) points[points.length - 1] = [`${last[0]} ${plain}`, last[1]];
    else points.push([plain, below]);
    open = true;
  }
  return { points, dropped };
}

const DROPPED = { code: { what: "Code and tables", why: "A line about you is plain words." }, links: { what: "Lines that only name another file", why: "AMC does not follow them." } } as const;

/**
 * `first` is the kind of a line that stands below no known heading and says nothing about its kind itself. A file is
 * `wrapped`: people break its lines by hand. In a pasted answer every line is a point of its own.
 */
export function cutLines(text: string, first: LineKind, wrapped = false): CutText {
  // The fields at the top of a note are for the program that wrote it.
  const words = text.replace(/^\uFEFF?---\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/, "").replace(/<!--[\s\S]*?(?:-->|$)/g, "");
  const { points, dropped } = pointsOf(words, first, wrapped), pieces = points.flatMap(([point, kind]) => cutLong(point).map(one => [one, kind] as const));
  const lines: BringLine[] = [], remarks: Stays[] = [];
  let read = 0;
  for (; read < pieces.length && lines.length < MOST_LINES; read++) {
    const line = asLine(...pieces[read]!);
    if (REMARK.test(line.text ?? "")) remarks.push({ what: line.text!, why: "This is a remark about the answer." });
    else if (line.text !== "") lines.push(line);
  }
  const more = pieces.length - read;
  return { lines, leftOut: [...[...dropped].map(one => DROPPED[one]), ...remarks,
    ...(more <= 0 ? [] : [{ what: more === 1 ? "1 more line" : `${more} more lines`, why: `AMC shows ${MOST_LINES} lines of one text.` }])] };
}
