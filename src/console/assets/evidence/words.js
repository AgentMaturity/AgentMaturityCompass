// The words of Evidence: days and times, the chain, one record, its check. No page and no request in here, so each
// sentence can be tested (tests/console/look/evidenceWords.test.ts).
import { clock, day as date } from "../look/dates.js";
import { plainCode } from "../plainError.js";

export { clock };
export const midnight = (now) => new Date(now).setHours(0, 0, 0, 0);
export const exactClock = (at) => clock(at, { seconds: true });
export const dayAndYear = (at) => date(at);
/** "Today", "22 December", and with the year when it is not this one. */
export function day(at, now = Date.now()) {
  if (midnight(at) === midnight(now)) return "Today";
  return date(at, { year: new Date(at).getFullYear() !== new Date(now).getFullYear() });
}
/** In the middle of a sentence. */
export const dayInside = (at, now) => day(at, now).replace("Today", "today");
/** As it stands on a seal: 22 DEC 2026. */
export const inked = (at) => date(at, { short: true }).toUpperCase();

export const count = (number, one, many = `${one}s`) => `${Number(number).toLocaleString("en-US")} ${number === 1 ? one : many}`;
/** The words on a page end without a point where they stand in a list. */
export const bare = (sentence) => String(sentence).replace(/\.$/, "");

/** What a screen reader hears after a search. The page knows only the part that it has. */
export const found = (number, more) => (more ? `The newest ${count(number, "record")}. There are more.` : count(number, "record"));

export const KINDS = [["", "All"], ["chat", "Chats"], ["action", "Agents"], ["decision", "Decisions"], ["change", "Changes"], ["refused", "Refused"]];

/** Some records of a day matter more than others: decisions, stops, refusals, changes. The server marks them. */
export const important = (records) => records.filter((record) => record.front);

/* ---- the chain of all records ---- */

/** Why the end of the chain was not checked, and what that means. The names come from the server. */
const NO_END = "AMC could not check the end of the chain.";
const WHY = {
  quick: ["AMC has not checked the end of the chain yet.", "The records that AMC read fit. The whole check also looks for missing records at the end."],
  "no-note": [NO_END, "There is no note yet of where the records ended. AMC writes one when a chat or a run ends."],
  "unread-note": [NO_END, "AMC could not read its note of where the records ended. Check again, or run amc verify in the workspace folder."],
  "other-store": [NO_END, "The chats of this folder lie in another store. The note of the end belongs to them, not to these records."],
  fewer: ["Records may be missing at the end of the chain.", "An earlier check saw more records than this one. Run amc verify in the workspace folder."]
};

/** What the last check of the whole chain allows AMC to say. Whole only when it said so itself. */
export function chainWords(chain, total, now = Date.now()) {
  if (!chain) return { state: "grey", title: "AMC has not checked the chain yet.", lines: ["The first check comes about a minute after AMC starts."] };
  const last = `Last check ${dayInside(chain.checkedAt, now)}, ${clock(chain.checkedAt)}.`;
  const key = chain.keyPinned === false && "AMC checked with the key on this computer.";
  if (chain.ok === false) return { state: "broken", title: "The chain of records does not fit any more.",
    lines: [chain.problem?.words ?? "Run amc verify in the workspace folder.", last], first: chain.problem?.recordId ?? null };
  if (chain.ok !== true) return { state: "grey", title: "AMC could not finish its check of the chain.",
    lines: [chain.problem?.words, last].filter(Boolean) };
  if (chain.end === "newer") return { state: "grey", title: "The chain of records fits.", lines: [
    `AMC notes its end whenever a chat or a run ends. ${count(chain.newer, "record")} came after the last note.`, last] };
  if (chain.end !== "fits") {
    const [title, why] = WHY[chain.why] ?? [NO_END];
    return { state: "grey", title, lines: [why, last].filter(Boolean) };
  }
  const later = total - chain.records;
  return { state: "whole", title: "No record is missing from the chain.", lines: [
    later > 0 ? `${last} ${count(later, "record")} came after it.` : last,
    chain.texts === "not-read" && "AMC checked the seals of all records, not the stored texts.",
    key
  ].filter(Boolean) };
}

/* ---- one record ---- */

const CHANGES = { add: "A new account", password: "A new password", revoke: "The account was closed", roles: "Other roles", init: "The first account" };
const SCOPES = { workspace: "Every agent that AMC controls", agent: "One agent", tool_class: "One kind of tool", provider: "One AI company" };
const MODES = { stop_all: "AMC refuses every action and every question to an AI", stop_new_effects: "AMC refuses every action that changes something. Reading goes on",
  SIMULATE: "A simulation. Nothing real happens", EXECUTE: "For real" };
const DECISIONS = { APPROVE_EXECUTE: "Yes", allow: "Yes", DENY: "No", deny: "No", APPROVE_SIMULATE: "Yes, as a simulation only" };
const RESULTS = { OK: "Done", ok: "Done", DENIED: "Refused. It did not run", ERROR: "It failed", error: "It failed", CANCELLED: "Cancelled",
  TOOL_OUTCOME_UNKNOWN: "It may have run. AMC does not know how it ended" };
const NAMES = { "Refused at": "Where AMC refused it", Mode: "What it means", Account: "The account of", Scope: "What it holds for", Expires: "The request ends",
  "Who can decide": "Who may decide", "Approvals needed": "People who must say yes", Request: "Request", Turn: "Question number", "Step number": "Step" };
const STAGES = { "credentials-verified": "The sign-in was right", asked: "Asked", refused: "Refused", "code-accepted": "The code was right", "not-saved": "It was not saved" };
const OWN = { Stage: STAGES, Change: CHANGES, Scope: SCOPES, Mode: MODES, Decision: DECISIONS, Result: RESULTS };
/** Ids and numbers that help only when a person looks closer. They show in Pro. */
const CLOSER = new Set(["Request", "Stop", "Report", "Run", "Memory", "Turn", "Step number", "Project", "Revision", "Refused at", "Rule"]);

/** Facts whose value is a code of the server. Every other one is a name or a sentence that somebody chose, and stays letter for letter. */
const CODED = new Set(["Action", "Change", "Decision", "Mode", "Refused at", "Result", "Rule", "Scope", "Stage", "Step"]);
const codeWords = (value) => (/^[A-Z][A-Z0-9_]+$/.test(value) || /^[a-z]+_[a-z_]+$/.test(value) ? plainCode(value) : value);

/** One fact of the server in plain words, or null when it says nothing: [name, value, only in Pro]. */
export function factWords({ name, value }, _ = 0, all = []) {
  if (name === "Reason" && /^(Approved|Denied)$/.test(value)) return ["Reason", "No reason given", false];
  const coded = CODED.has(name) || (name === "Applies to" && all.some((fact) => fact.name === "Scope" && fact.value === "tool_class"));
  const text = name === "Expires" && Number.isFinite(Date.parse(value)) ? `${dayAndYear(Date.parse(value))}, ${clock(Date.parse(value))}`
    : name === "Who can decide" ? value.split(", ").map(codeWords).join(" or ")
    : (Object.hasOwn(OWN, name) && Object.hasOwn(OWN[name], value) ? OWN[name][value] : coded ? codeWords(value) : value);
  return [Object.hasOwn(NAMES, name) ? NAMES[name] : name, text, CLOSER.has(name)];
}

const ACTION = ["That what the agent did was right.", "What someone changed later, outside AMC."];
/** What a record does not show, by its kind. Every one of them is true for every record of the kind. */
const NOT = {
  chat: ["That the answer is right.", "What someone did with it."],
  action: ACTION,
  decision: ["That the decision was right.", "That the person read every line."],
  change: ["That the change was a good one.", "Why it was needed."],
  other: ["More than AMC wrote down here."]
};
export function notShown({ kind, strength, type }) {
  if (strength === "told") return ["That the other program told the truth.", "What it left out."];
  if (strength === "made") return ["How it goes with real work."];
  if (/_LOGIN_/.test(type)) return ["What the person did after that."];
  if (/_DENIED$|_REFUSED$/.test(type)) return ["Why the agent wanted to do it.", "What it tried another way, outside AMC."];
  return Object.hasOwn(NOT, kind) ? NOT[kind] : NOT.other;
}

/** What became of the text that belongs to a record. */
export const TEXTS = {
  kept: "",
  removed: "The words are no longer kept. The record and its seal are.",
  locked: "The words are locked. AMC cannot open them now.",
  missing: "The words are missing. They should be here.",
  changed: "Do not rely on this record. Its words were changed."
};

/** Which picture hangs on the record. "Signed" only when it is, and a seal that does not fit is never whole. */
export function sealOf({ signed, text }, check) {
  if (check?.seal === "broken" || check?.text === "changed" || check?.before === "broken" || check?.after === "broken" || text === "changed") return "broken";
  return signed ? "whole" : "none";
}

/** The answer to "Check it again": a headline, and what exactly fits. The server says ok only when every part fits. */
export function checkWords(check, text) {
  const at = `Checked at ${clock(check.checkedAt)}.`;
  const bad = [
    check.seal === "broken" && "The seal does not fit this record.",
    check.text === "changed" && "The words do not fit the seal.",
    check.before === "broken" && "It does not fit the record before it.",
    check.after === "broken" && "The record after it does not fit."
  ].filter(Boolean);
  if (bad.length) return { good: false, title: `${at} Do not rely on this record.`, lines: [...bad, "Run amc verify in the workspace folder."] };
  const next = { fits: { fits: "The seal fits the records before and after it.", last: "The seal fits the record before it. Nothing came after it yet." },
    first: { fits: "The seal fits the record after it. It is the first of the chain.", last: "It is the only record of the chain." } };
  const chained = next[check.before][check.after];
  const known = check.keyPinned === false && "AMC checked with the key on this computer.";
  if (check.seal === "none") return { good: null, title: `${at} This record has no seal.`,
    lines: ["AMC made this record while signing was switched off.", chained.replace("The seal fits", "It fits")] };
  const words = check.text === "fits" ? "The words fit the seal." : `AMC did not check the words. ${TEXTS[text] ?? ""}`.trim();
  return { good: check.text === "fits" ? true : null, title: `${at} ${check.text === "fits" ? "Nothing changed." : "The seal fits."}`,
    lines: [words, chained, known].filter(Boolean) };
}
