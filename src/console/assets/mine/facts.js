import { count, when } from "../connections/facts.js";
import { PROGRAMS, SMALL } from "../chat/ais.js";

export const kinds = { name: "What to call you", answers: "How you like answers", language: "Your language",
  work: "Your work", tools: "Which AI for what" };
/** The kinds a chat can have been given: the ones above, and the two texts of the person. */
const given = { ...kinds, text: "Your text for every AI", way: "Your own way of answering" };
export const ownCount = (text, { textCharacters }, most = textCharacters) => `${text.length.toLocaleString("en")} of ${most.toLocaleString("en")} characters`;
export const jobs = { write: "Texts", research: "Research", code: "Code", data: "Tables and numbers", plan: "Plans" };
/** The languages that a press can choose, on this page and under an answer in a chat. */
export const LANGUAGES = {
  de: "German", en: "English", fr: "French", es: "Spanish", it: "Italian", pt: "Portuguese", tr: "Turkish", ar: "Arabic",
  hi: "Hindi", zh: "Chinese"
};
export const questions = {
  name: ["What should AMC call you?"],
  answers: ["Short answers or long ones?", ["Short", "Short answers first. Details when I ask."], ["Long", "Long answers, with the reasons."]],
  language: ["Which language?", ...Object.values(LANGUAGES).map((name) => [name, `Answer in ${name}.`]), ["Other", ""]]
};

/** Half a year. Then the page asks once whether a line is still true. Nothing happens by itself. */
const OLD = 183 * 24 * 60 * 60 * 1000;
export const isOld = (line, now) => line.on && now - Date.parse(line.checked ?? line.at) > OLD;
export function origin(line, now) {
  const from = line.from === "asked" ? line.because || "You chose it" : line.from === "you" ? "You wrote it"
    : line.from === "brought" ? "Brought from " + (line.assistant || "another assistant") : "Source unknown";
  return [from, when(line.at, now, true)];
}

export function noteHeading(note, back, preview) {
  if (note.damaged) return ["AMC cannot read your note.", "No AI gets it."];
  if (back) return preview ? ["This is what an AI gets.", "Word for word.", "AMC adds these words after your question."]
    : ["Nothing goes along now.", "No new lines go to this AI."];
  if (!note.allowed) return ["Switched off here.", "No AI gets your note."];
  if (!note.on) return ["Paused.", "No AI gets new lines.", "Nothing is lost. Your lines wait behind the glass."];
  const n = note.lines.filter(l => l.on !== false).length;
  const own = note.always?.on;
  if (!n && note.lines.length && !own) return ["All lines are off.", "No lines go along."];
  return [n ? count(n, "line") + " about you." : own ? "Your text for every AI." : "Nothing about you yet.",
    !n && !own ? "Answer what you like." : note.goesAlong ? "Your chosen AIs can read this." : "Nothing goes along.",
    "AMC remembers what you tell it, and asks before it remembers anything else."];
}

export function recipients(note, options) {
  if (!options) return options;
  const ids = options.providers.filter(p => p.id !== "stub" && (p.credential?.configured || p.plan || p.id === SMALL ||
    Object.hasOwn(PROGRAMS, p.id) && note.order.some(a => a.provider === p.id))).map(p => p.id);
  // Keep a disabled company reachable even after disconnecting its last AI.
  return note.companies.filter(c => c.ais.some(id => ids.includes(id) || note.hiddenFrom.includes(id)))
    .map(c => ({ ...c, local: c.ais.some(id => id === SMALL || Object.hasOwn(PROGRAMS, id)),
      off: c.ais.some(id => note.hiddenFrom.includes(id)), connected: c.ais.some(id => ids.includes(id)) }));
}

export function companyChange(was, company) {
  const rest = was.filter(id => !company.ais.includes(id));
  return { was, is: rest.length < was.length ? rest : [...was, ...company.ais] };
}

export function usedKinds(answer) {
  if (!answer) return "AMC cannot confirm what this chat was given.";
  const used = new Set(answer.map(kind => given[kind]));
  return used.size ? "AMC included " + [...used].map((words) => words[0].toLowerCase() + words.slice(1)).join(", ") + "." : "AMC added no lines.";
}

export function choices(note, options) {
  const models = (options?.providers ?? []).filter(p => p.credential?.configured || p.plan || p.id === SMALL)
    .flatMap(p => (p.models ?? []).map(m => ({ provider: p.id, model: m.id })));
  const all = [...note.order, ...Object.values(note.work), ...models].filter(a => a?.model && a.provider !== "stub");
  return [...new Map(all.map(a => [JSON.stringify([a.provider, a.model]), a])).values()];
}
