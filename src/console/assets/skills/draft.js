import { skillFromChat } from "../keptSkill.js";

export const slug = name => name.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "")
  .replace(/[^a-z0-9_-]+/g, "-").replace(/^[-_]+|-+$/g, "");

/** A long text stays one field: hundreds of lines with a field each are slow and hard to read. So does a text with an empty line in it, such as a letter. */
const MOST_LINES = 80;
/** From a skill that stands there: its own words, or a copy with a name of its own. */
export function draftFrom(name, { own, about, text, blanks }) {
  const lines = text.split("\n"), whole = lines.length > MOST_LINES || /\n\s*\n/.test(text.trim());
  return { name: own ? name : "my-" + slug(name), about, steps: whole ? [text] : lines, whole, blanks };
}

const CODE = /^\s*(?:```|~~~)/, LONGEST_MARK = 1_000;
const BOLD = new RegExp(`(\\*{2,3}|(?<![\\p{L}\\p{N}_])_{2,3})(?=\\S)(.{1,${LONGEST_MARK}}?)(?<=\\S)\\1`, "gu");
const ITALIC = new RegExp(`(?<![\\p{L}\\p{N}*_])([*_])(?=[^\\s*_])(.{1,${LONGEST_MARK}}?)(?<=[^\\s*_])\\1(?![\\p{L}\\p{N}*_])`, "gu");
/** The words of an answer without the signs of Markdown: no stars, no # before a heading, a dash before each point of a list.
 *  Code keeps every sign. */
function unmarked(text) {
  let code = false;
  return text.split(/\r?\n/).map(line => {
    if (CODE.test(line)) code = !code;
    if (code || CODE.test(line)) return line;
    return line.replace(/^ {0,3}#{1,6}\s+/, "").replace(/^(\s*)[*+]\s+/, "$1- ")
      .split(/(`[^`]+`)/).map((part, at) => at % 2 ? part : part.replace(BOLD, "$2").replace(ITALIC, "$2")).join("");
  }).join("\n").trim();
}

/** "1. Open the window" */
const STEP = /^ {0,3}\d{1,3}[.)]\s+(?=\S)/;
/** A heading, or one sentence that ends with a colon. */
const announces = line => /^ {0,3}#{1,6}\s/.test(line) || (/:[*_]*\s*$/.test(line) && !/[.!?]\s/.test(line));
/** The steps of an answer that is a list of steps, with at most one line behind them. Nothing for a letter, a table or a list
 *  with more under its points: such an answer stays in one piece, so nothing of it gets lost. */
function stepsIn(text) {
  const lines = text.split(/\r?\n/).filter(line => line.trim()), first = lines.findIndex(line => STEP.test(line)), last = lines.findLastIndex(line => STEP.test(line));
  if (last <= first || last - first >= MOST_LINES || lines.length > last + 2 || !lines.slice(0, first).every(announces) || !lines.slice(first, last).every(line => STEP.test(line))) return null;
  return lines.slice(first).map(line => unmarked(line.replace(STEP, "")));
}

export function draftOf(source) {
  if (!source) return { name: "", about: "", steps: [""] };
  const said = (source.you ?? "").replace(/\s+/g, " ").trim();
  const { name, about, text } = source.firstQuestion ? skillFromChat(source) : { name: (source.title || said).slice(0, 64), about: said, text: source.say };
  const steps = stepsIn(text);
  return { name, about, ...(steps ? { steps } : { steps: [unmarked(text)], whole: true }) };
}

const shapes = [
  [/\b(?:Mr|Mrs|Ms|Dr)\.? [A-Z]\w+/g, "This names a person."],
  [/\b[\w.+-]{1,80}@[\w-]+(?:\.[\w-]+)+/g, "This is a mail address."],
  [/\+?\d(?:[ /-]?\d){5,}/g, "This is a long number."],
  [/\b(?:\d{1,4} [A-Z]\w+ (?:Street|Road|Avenue|Lane)|[A-ZÄÖÜ][a-zäöüß]+(?:straße|strasse|weg|platz) \d+)/g, "This is an address."]
];

export function personal(text, people) {
  const names = new Set(people.flatMap(n => n.toLowerCase().split(/[^\p{L}]+/u)).filter(n => n.length > 1));
  const hits = shapes.flatMap(([pattern, reason]) => [...text.matchAll(pattern)]
    .map(match => ({ at: match.index, word: match[0], reason })));
  for (const m of text.matchAll(/\p{L}+/gu)) {
    if (names.has(m[0].toLowerCase())) hits.push({ at: m.index, word: m[0], reason: "This names a person." });
  }
  return hits.sort((a, b) => a.at - b.at);
}

export function issueWith(draft, skills, own = "") {
  const name = own || slug(draft.name);
  if (!name) return "Write a name using letters from A to Z or numbers.";
  if (!own && skills.some(k => k.state !== "refused" && k.name.toLowerCase() === name)) return "You already have a skill with this name. Choose another.";
  if (!draft.about.trim() || /[\r\n\u0085\u2028\u2029]/.test(draft.about)) return "Describe what it does in one line.";
  if (!draft.steps.some(t => t.trim())) return draft.whole ? "Write the text." : "Write the first step.";
  return "";
}

const placeIn = (d, blank) => d.steps.join("\n").search(new RegExp("\\$" + blank + "\\b"));
const has = (d, blank) => placeIn(d, blank) >= 0;
/** A blank that was added here and taken out of the text again is none. One that stood in the file keeps its place in the order,
 *  and the new ones follow in the order of the text. */
export const bodyOf = (d, stood = []) => {
  const all = d.blanks ?? [], added = all.filter(one => !stood.includes(one) && has(d, one)).sort((a, b) => placeIn(d, a) - placeIn(d, b));
  return { name: slug(d.name), about: d.about, text: d.steps.join("\n"), blanks: [...all.filter(one => stood.includes(one)), ...added] };
};
export const hasBlanks = d => (d.blanks ?? []).some(one => has(d, one)) || has(d, "ARGUMENTS");
/** "for whom" becomes `for_whom`. */
export const blankName = words => words.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9_]+/g, "_").replace(/^[_\d]+|_+$/g, "").slice(0, 32);
