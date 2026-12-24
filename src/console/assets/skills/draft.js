import { skillFromChat } from "../keptSkill.js";

export const slug = name => name.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "")
  .replace(/[^a-z0-9_-]+/g, "-").replace(/^[-_]+|-+$/g, "");

/** A long text stays one field: hundreds of lines with a field each are slow and hard to read. */
const MOST_LINES = 80;
/** From a skill that stands there: its own words, or a copy with a name of its own. */
export function draftFrom(name, { own, about, text, blanks }) {
  const lines = text.split("\n"), whole = lines.length > MOST_LINES;
  return { name: own ? name : "my-" + slug(name), about, steps: whole ? [text] : lines, whole, blanks };
}

export function draftOf(source) {
  if (source?.firstQuestion) {
    const { name, about, text } = skillFromChat(source);
    return { name, about, steps: text.split(/\r?\n/) };
  }
  const about = (source?.you ?? "").replace(/\s+/g, " ").trim();
  return { name: (source?.title || about).slice(0, 64), about, steps: source ? source.say.split(/\r?\n/) : [""] };
}

const shapes = [
  [/\b(?:Mr|Mrs|Ms|Dr)\.? [A-Z]\w+/g, "This names a person."],
  [/\b[\w.+-]{1,80}@[\w-]+\.[\w.-]+/g, "This is a mail address."],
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
  if (!draft.steps.some(t => t.trim())) return "Write the first step.";
  return "";
}

const has = (d, blank) => d.steps.some(line => new RegExp("\\$" + blank + "\\b").test(line));
/** A blank that was added here and taken out of the text again is none. One that stood in the file keeps its place in the order. */
export const bodyOf = (d, stood = []) => ({ name: slug(d.name), about: d.about, text: d.steps.join("\n"), blanks: (d.blanks ?? []).filter(one => stood.includes(one) || has(d, one)) });
export const hasBlanks = d => (d.blanks ?? []).some(one => has(d, one)) || has(d, "ARGUMENTS");
/** "for whom" becomes `for_whom`. */
export const blankName = words => words.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9_]+/g, "_").replace(/^[_\d]+|_+$/g, "").slice(0, 32);
