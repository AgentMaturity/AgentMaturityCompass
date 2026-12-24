// A long search ("Research") is a row of ordinary questions in one chat: the plan, one question for each part, the report.
// This file writes those questions and reads them again, so the chat itself says how far the search is. Nothing here knows
// the page or the server.

export const MOST_PARTS = 8;
/** What "Go on" asks for after an answer that stopped before its end. */
export const GO_ON = "Go on where you stopped.";
const LONGEST = 400, NOTE = 160; // characters of a part, and of the words beside a source
const HEAD = "Research: ", ALL = "\n\nAll parts of this research:\n", LIST = "\n\nSources:\n";
const PLAN = "\n\nFirst write only the plan: 3 to 6 short questions that together answer this, as a numbered list, one line for each. "
  + "Use the language of my question. Do not answer them yet and do not look anything up yet.";
const HOW = {
  web: "Look this up on the web now. Prefer the original source over a report about it. Give numbers and dates. Say where the sources disagree, and where you found nothing.",
  folder: "Look for this in the files of the folder now, and open each file that you use. Give numbers and dates. Say where the files disagree, and where you found nothing."
};
const REPORT = "Write the report now, in the language of my first question. Begin with the answer in a few sentences. Then go through the findings under short headings. "
  + "End with what stays open. Use only what you found in this chat, and look nothing up any more. After each sentence that states a fact, put the number of its source in square brackets, like [2]. "
  + "Use only numbers of the list below. A sentence without a source on this list has to say that it is your own view.";

const oneLine = (text) => text.replace(/\s+/g, " ").trim();
const short = (text, most) => (text.length > most ? `${text.slice(0, most)}…` : text);

/* ---- the plan ---- */

export const planAsk = (question) => HEAD + question.trim() + PLAN;
/** The words that the person wrote, when this question asks for a plan. Else "". Words for the whole chat may stand behind it. */
export const plannedIn = (you) => (you.startsWith(HEAD) && you.includes(PLAN) ? you.slice(HEAD.length, you.indexOf(PLAN)) : "");

/** The lines of a list that an AI wrote. */
export function partsIn(answer) {
  return answer.split("\n").map((line) => /^\s{0,3}(?:\d{1,2}[.)]|[-*+])\s+(.+)$/.exec(line)?.[1]).filter(Boolean)
    .map((line) => short(oneLine(line.replace(/[*_`]{1,3}/g, "")), LONGEST)).filter(Boolean).slice(0, MOST_PARTS);
}

/* ---- the parts ---- */

const head = (at, parts) => `Part ${at + 1} of ${parts.length}: ${parts[at]}`;
/** The first part carries the whole plan. So the AI knows it, and so does the page after a reload. */
export const partAsk = (parts, at, where) => `${head(at, parts)}\n\n${HOW[where]}${
  at === 0 ? ALL + parts.map((part, index) => `${index + 1}. ${part}`).join("\n") : ""}`;
export const cleanParts = (parts) => parts.map((part) => short(oneLine(part), LONGEST)).filter(Boolean).slice(0, MOST_PARTS);

function planOf(you) {
  const at = you.startsWith("Part 1 of ") ? you.indexOf(ALL) : -1;
  if (at < 0) return null;
  const parts = you.slice(at + ALL.length).split("\n").map((line) => /^\d{1,2}\. (.+)$/.exec(line)?.[1]).filter(Boolean);
  return parts.length && parts.length <= MOST_PARTS && you.startsWith(`${head(0, parts)}\n`) ? parts : null;
}

/* ---- the report ---- */

const kindOfList = /^(\d{1,3})\. (?:(https?:\/\/\S+)|File: (.+))$/;
/** The question for the report, made to fit. The words beside a source go first, then sources from the end.
 *  @param {{ url?: string, file?: string, note?: string }[]} sources
 *  @param {number} most bytes that a message may have */
export function reportAsk(sources, most) {
  const line = ({ url, file, note }, index, notes) => `${index + 1}. ${url ?? `File: ${file}`}${notes && note ? `\n   You wrote: “${short(oneLine(note), NOTE)}”` : ""}`;
  const text = (list, notes) => REPORT + (list.length ? LIST + list.map((one, index) => line(one, index, notes)).join("\n") : "\n\nThere is no source. Say so at the start.");
  const fits = (words) => new TextEncoder().encode(words).length <= most;
  if (fits(text(sources, true))) return text(sources, true);
  let list = sources;
  while (list.length && !fits(text(list, false))) list = list.slice(0, -1);
  return text(list, false);
}
export const isReport = (you) => you.startsWith(REPORT);
/** The sources of a report, from the question that asked for it: [{ n, url } or { n, file }]. */
export function sourcesIn(you) {
  const at = isReport(you) ? you.indexOf(LIST) : -1;
  return at < 0 ? [] : you.slice(at + LIST.length).split("\n").map((line) => kindOfList.exec(line)).filter(Boolean)
    .map(([, n, url, file]) => ({ n: Number(n), ...(url ? { url } : { file }) }));
}

/** The report as a file: its words, and the list that its numbers mean. Every other answer as it is. */
export function reportFile({ you, say }) {
  const list = sourcesIn(you).map(({ n, url, file }) => `${n}. ${url ? `<${url}>` : file}`);
  return `${say}\n${list.length ? `\n## Sources\n\n${list.join("\n")}\n` : ""}`;
}

const NUMBERS = String.raw`(?:\[\d{1,3}(?:[ \t]{0,3}[,;][ \t]{0,3}\d{1,3}){0,9}\][ \t]{0,3})+`;
const BEHIND = new RegExp(`([.!?…]["”’)]{0,3})[ \\t]{0,3}(${NUMBERS})`, "gu"); // "It opens at nine.[2]"
const FEW = 4; // words: less is a label and no statement
/** Which sentences of a report name a source of its list: { all, without }. Headings and code are no statements.
 *  @param {Set<number>} known */
export function checkSources(say, known) {
  const lines = say.replace(/^ {0,3}(`{3,}|~{3,})[^]*?(?:^ {0,3}\1|$(?![^]))/gm, "").split("\n"), found = [];
  const sentences = new Intl.Segmenter(undefined, { granularity: "sentence" });
  for (const [at, line] of lines.entries()) {
    const text = line.trim(), row = text.startsWith("|");
    if (!text || /^#{1,6}\s/.test(text) || /^[-|: \t]+$/.test(text) || row && /^\s*\|?[-|: \t]+$/.test(lines[at + 1] ?? "")) continue;
    if (row) found.push(text.replace(/^\||\|$/g, "").replaceAll("|", " · "));
    else for (const { segment } of sentences.segment(text.replace(/^(?:[-*+>]|\d{1,2}[.)])\s+/, "").replace(BEHIND, " $2$1 "))) found.push(segment);
  }
  const all = found.map((one) => oneLine(one.replace(/[*_`]{1,3}/g, ""))).filter((one) => one.replace(/\[[\d ,;]+\]/g, "").split(/\s+/).filter((word) => /\p{L}|\p{N}/u.test(word)).length >= FEW);
  return { all: all.length, without: all.filter((one) => ![...one.matchAll(/\[([\d ,;]+)\]/g)].some(([, numbers]) => numbers.split(/[,;]/).some((n) => known.has(Number(n))))) };
}

/* ---- how far it is ---- */

/** The newest search of a chat, or null. next: the part that comes now, or parts.length for the report.
 *  An answer that stopped at a limit and went on is one answer. `offered`: the turn that holds the plan. `read`: all turns that the answered parts took.
 *  @param {{ you: string, say: string }[]} turns
 *  @param {boolean} whole whether the last answer is complete */
export function studyIn(turns, whole) {
  const start = turns.findLastIndex(({ you }) => plannedIn(you));
  if (start < 0) return null;
  const question = plannedIn(turns[start].you), later = turns.slice(start + 1);
  const all = (turn) => { const from = turns.indexOf(turn), to = turns.findIndex(({ you }, at) => at > from && you !== GO_ON); return turns.slice(from, to < 0 ? undefined : to); };
  const done = (turn) => Boolean(turn) && all(turn).some(({ say }) => say) && (whole || !all(turn).includes(turns.at(-1)));
  const parts = planOf(later.findLast(({ you }) => planOf(you))?.you ?? "");
  if (!parts) return { question, parts: null, offered: all(turns[start]).at(-1), offer: done(turns[start]) ? partsIn(all(turns[start]).map(({ say }) => say).join("\n")) : null };
  const answers = parts.map((_, at) => later.findLast((turn) => turn.you.startsWith(`${head(at, parts)}\n`) && done(turn)));
  const missing = answers.findIndex((turn) => !turn), report = later.findLast(({ you }) => isReport(you));
  return { question, parts, answers, read: answers.filter(Boolean).flatMap(all), next: missing < 0 ? parts.length : missing, report: done(report) ? report : null };
}

/** What a question of a search says to a person, and the rest, which is meant for the AI. null for every other question. */
export function shownAs(you) {
  const question = plannedIn(you);
  if (question) return { text: HEAD + question, rest: you.slice(HEAD.length + question.length).trim() };
  if (isReport(you)) return { text: "Write the report.", rest: you };
  const [first, ...rest] = you.split("\n\n");
  return /^Part \d of \d: /.test(first) && Object.values(HOW).some((how) => rest[0]?.startsWith(how)) ? { text: first, rest: rest.join("\n\n") } : null;
}
