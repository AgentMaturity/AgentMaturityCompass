// A chat as questions with their answers, made of the events that AMC keeps. Nothing here knows the page or the server.
import { clock, day } from "../look/dates.js";

/** How nativeTaskSubmission.js puts text files behind the words of a question. */
const FILES = "\n\nAttached UTF-8 text (reference data included in this prompt, not separate uploaded objects):\n";

/** The words that a person wrote, and the names of the files that went along with them. */
function wordsOf(text) {
  const at = text.lastIndexOf(FILES);
  if (at >= 0) {
    try {
      const files = JSON.parse(text.slice(at + FILES.length));
      if (Array.isArray(files)) return { you: text.slice(0, at), files: files.map(({ name }) => String(name)) };
    } catch {
      // The person wrote that line, so it is a part of the words.
    }
  }
  return { you: text, files: [] };
}

/** With a skill, the line as the person typed it: "/letter Rosa". So it is also asked again with the skill. */
function partsOf({ text, skill }) {
  const parts = wordsOf(text);
  return skill ? { ...parts, you: `/${skill.name}${skill.alone ? "" : ` ${parts.you}`}` } : parts;
}

/** The parts of one chat that the page has already, put in front of what AMC sent now. Nothing is left out in between. */
export function joined(have, chat) {
  const first = chat.events[0]?.cursor;
  if (first === undefined || have?.task.taskId !== chat.task.taskId) return chat;
  const older = have.events.filter(({ cursor }) => cursor < first);
  return older.at(-1)?.cursor === first - 1 ? { ...chat, events: [...older, ...chat.events], noMore: have.noMore } : chat;
}

/** A chat that takes no more words: closed, put away, gone on in a newer chat, led by AMC itself, or begun in the terminal. */
export const over = task => Boolean(task && (task.trial || task.queue || task.terminal || task.archived || task.continuedBy || task.state === "closed"));

/** A question can hold pictures, and each one is an event of its own: before the words or after them. */
const goesWith = (event, turn) => turn && !turn.say && turn.steps.length === 0
  && (event.attachment ? true : turn.you === "" && turn.pictures.length > 0);

/** The open chat may have taken another step since AMC read the list. */
export function lastReadFolder({ chat, open, agent, readFolders, signedOut }, taskId, agentId = agent) {
  if (signedOut || agentId !== agent) return "";
  const listed = readFolders && Object.hasOwn(readFolders, taskId) ? readFolders[taskId] : "";
  if (!chat || taskId !== open || taskId !== chat.task?.taskId || agentId !== (chat.task.agentId ?? agent)) return listed;
  return chat.events?.findLast(event => event.kind === "tool-update" && event.status === "completed" && event.readFolder)?.readFolder ?? listed;
}

function step(turn, { toolCallId: id, text, kind, status = "", refused, allowed, ended, missed, file, readFolder }) {
  const known = id ? turn.steps.findIndex((one) => one.id === id) : -1;
  const title = kind === "tool" ? (file ? `${text} ${file}` : text) : turn.steps[known]?.text || "Tool update";
  const next = { id, text: title, status, ...(text && text !== title && { output: text }), ...(refused && { refused }), ...(allowed && { allowed }), ...(ended && { ended }), ...(missed && { missed }), ...(readFolder && { readFolder }) };
  return known < 0 ? [...turn.steps, next] : turn.steps.map((one, index) => (index === known ? next : one));
}

/**
 * The questions of a chat in their order. `say` is the answer as Markdown, empty as long as there is none. `n` is the number
 * of the question in the chat, as AMC counts them for a copy, or null when the page did not get the beginning of the chat.
 * `during`: the words went into the running work ("Send it now"), so they belong to the turn before them and have no number.
 * `part`: the number of the question that such words belong to.
 */
export function turnsOf(events, task) {
  if (task.helperId) return programTurns(events, task);
  const turns = [], counted = events.some(({ kind, message }) => kind === "user" && message);
  const change = (patch) => { turns[turns.length - 1] = { ...turns.at(-1), ...patch }; };
  for (const event of events) {
    const turn = turns.at(-1);
    if (event.kind === "user") {
      if (event.message || !goesWith(event, turn)) { // `message`: the number, where AMC says it
        const n = event.message ?? (counted || task.droppedEvents > 0 ? null : turns.length + 1);
        turns.push({ n, ...(counted && !event.message && turns.length > 0 && { during: true, part: turn.part ?? turn.n }), you: "", files: [], pictures: [], say: "", steps: [] });
      }
      change(event.attachment ? { pictures: [...turns.at(-1).pictures, event.attachment] } : partsOf(event));
    } else if (turn && event.kind === "assistant") {
      if (task.tools === "web" || event.web) {
        (turn.blocks ??= []).push(event.text);
        if (event.web) turn.web = event.web;
      }
      change({
        say: [turn.say, event.text].filter(Boolean).join("\n\n"), at: event.at ?? null, record: event.recordId ?? null,
        provider: event.provider ?? task.provider, model: event.model ?? task.model, answered: event.answered, costUsd: event.costUsd ?? null
      });
    } else if (event.kind.startsWith("tool")) {
      if (!turn) turns.push({ n: null, lost: true, you: "Earlier question unavailable", files: [], pictures: [], say: "", steps: [] });
      change({ steps: step(turns.at(-1), event) });
    }
  }
  return turns;
}

// The program route returns one plain question and, at most, one finished answer per revision.
// Failure and refusal text comes from AMC and must never be copied as part of Codex's answer.
function programTurns(events, task) {
  const turns = [];
  for (const event of events) {
    if (event.kind === "question") {
      turns.push({ n: event.turn, you: event.text, files: [], pictures: [], say: "", steps: [], helperId: task.helperId, notices: [] });
      continue;
    }
    const turn = turns.at(-1);
    if (!turn || turn.n !== event.turn) continue;
    if (event.kind === "answer") {
      turn.say = event.text;
      turn.record = event.recordId;
      if (event.turn === task.revision && task.state === "ready") turn.at = task.updatedAt;
    } else if (event.kind === "failure" || event.kind === "refusal") turn.notices.push(event.text);
  }
  return turns;
}

/**
 * What the record says about each of `count` answers: when it was complete, how long it took from the question on in milliseconds,
 * its cost, `thought` when the record holds what the AI was thinking, and `thinking`, for how long. null for a turn that never ended. Counted from the end: old rows can be missing.
 */
export function endsOf(rows, count) {
  const turns = [];
  let start = null;
  for (const { type, ts, cost, thinking, thought, eventHash } of rows) {
    if (type === "turn/start") { turns.push(null); start = ts; }
    if (type !== "turn/end") continue;
    if (start !== null) turns.pop();
    turns.push({ at: ts, took: start === null ? null : Math.max(0, ts - start), cost: cost ?? null, ...(thinking && { thought: eventHash, ...(thought && { thinking: thought }) }) });
    start = null;
  }
  return Array.from({ length: count }, (_, index) => turns[turns.length - count + index] ?? null);
}
/** The end of each turn, as endsOf gives it, at the last answer of that turn. Answers before "Send it now" have none of their own. */
export function endsAt(rows, turns) {
  const ends = endsOf(rows, turns.filter(({ during }) => !during).length);
  let at = -1;
  return turns.map(({ during }, index) => {
    if (!during) at += 1;
    return turns[index + 1]?.during ? null : ends[at];
  });
}
export const timesOf = (rows, count) => endsOf(rows, count).map((end) => end?.at ?? null);

const many = (number, word) => `${number} ${word}${number === 1 ? "" : "s"}`;
/** A length of time in words: "under a second", "12 seconds", "2 minutes 5 seconds", "1 hour 3 minutes". */
export function tookWords(took) {
  const seconds = Math.round(took / 1000), minutes = Math.floor(seconds / 60), hours = Math.floor(minutes / 60);
  if (seconds < 1) return "under a second";
  const [first, second] = hours ? [many(hours, "hour"), minutes % 60 && many(minutes % 60, "minute")]
    : [minutes ? many(minutes, "minute") : "", seconds % 60 && many(seconds % 60, "second")];
  return [first, second].filter(Boolean).join(" ");
}

export { clock };
/** A time that comes: "at 14:30", with its day when it is not today. */
export const moment = (time) => (new Date(time).toDateString() === new Date().toDateString() ? `at ${clock(time)}`
  : `on ${day(time, { year: false, name: true })}, ${clock(time)}`);

const dollars = (usd) => (usd === 0 ? "free" : usd < 0.01 ? "under $0.01" : `$${usd.toFixed(2)}`);

const priced = ({ usd, estimate }) => (estimate && usd >= 0.01 ? `about ${dollars(usd)}` : dollars(usd));

/** Whether this answer gave work to helpers. What they cost stands in records of their own. */
export const sentHelpers = turn => turn?.steps.some(({ text }) => text.split(" ")[0] === "delegate") ?? false;

/** What an answer cost, or null when nobody knows. The sum of a chat is the cost of its answer only when it has one. */
export function costOf({ cost }, task, answers) {
  if (cost) return priced(cost);
  const { basis, usd } = task?.usage?.apiCost ?? {};
  if (answers !== 1 || typeof usd !== "number" || !["provider-reported", "catalog-estimate"].includes(basis)) return null;
  return priced({ usd, estimate: basis === "catalog-estimate" });
}
/** What the whole chat cost, or null. unpriced: requests whose price nobody knows, so the sum is the lower end. */
export function sumOf(cost) {
  if (typeof cost?.usd !== "number") return null;
  if (cost.unpriced > 0) return cost.usd < 0.01 ? null : `at least ${priced(cost)}`;
  return priced(cost);
}

/** A chat that failed before its first question was kept holds nothing. It is no chat for a person. */
export const alive = ({ state, sessionId, trial, queue, pendingLeaseRetirement }) => Boolean(trial || queue || pendingLeaseRetirement) || sessionId !== null || state === "starting" || state === "running";

/** Nothing but words: no picture, and no work with tools. */
export const wordsOnly = (turns) => turns.every(({ pictures, steps }) => pictures.length === 0 && steps.length === 0);
/** The steps of Gemini belong to the record of their own chat, so a copy cannot take them along (src/session/forkConversation.ts). */
export const stepsStay = ({ task, turns }) => ["gemini", "gemini-audio"].includes(task.provider) && !wordsOnly(turns);
/**
 * What an AI gets when it goes on with this chat in a copy: "words" when there is nothing else, "whole" with all steps, or
 * "written" when the steps and pictures have to stay in the old chat. `upTo`: a question after that number is asked again, so
 * it counts only when the AI took steps for it.
 * @param {{ task: { provider: string, model?: string | null }, turns: any[] }} view
 * @param {{ provider: string, model?: string | null }} ai
 * @param {number} [upTo]
 */
export function along({ task, turns }, ai, upTo) {
  const later = turns.findIndex(({ n }) => n > upTo), goes = later < 0 || turns.slice(later).some(({ steps }) => steps.length > 0) ? turns : turns.slice(0, later);
  if (wordsOnly(goes)) return "words";
  // A picture goes along to the AI that got it. A step of Ollama goes back only to the model that took it, and Ollama takes no step of another AI.
  const other = task.provider !== ai.provider || task.model !== ai.model, apart = other && ([task.provider, ai.provider].includes("ollama") || goes.some(({ pictures }) => pictures.length > 0));
  // A picture that nobody answered has no AI that got it, so AMC does not copy it (src/session/forkConversation.ts).
  const alone = goes.slice(goes.findLastIndex(({ say, steps }) => say || steps.length > 0) + 1).some(({ pictures }) => pictures.length > 0);
  return apart || alone || stepsStay({ task, turns: goes }) ? "written" : "whole";
}

/** The only question of this chat failed, and nothing of its work can go along to this AI. Without a task the question never arrived. */
export const startsOver = (view, ai) => view.turns.length === 1 && (!view.task || along(view, ai, 0) !== "whole");

/** Whether a person can change this question and go on from there. AMC copies the words that stand before it, and nobody writes. */
export function canChange({ task, turns, busy, two, readOnly, stale, pending }, index) {
  const { n, you } = turns[index];
  return Boolean(task && you && n && !busy && !two && !readOnly && !stale && !pending && !task.trial && !task.queue && !task.helperId && typeof task.title === "string" && !task.terminal);
}

/** The heading in the list of chats under which a time stands. */
export function dayOf(time, now = Date.now()) {
  const start = new Date(now).setHours(0, 0, 0, 0);
  const ago = Math.ceil((start - time) / 86_400_000);
  return ago <= 0 ? "Today" : ago === 1 ? "Yesterday" : ago <= 7 ? "Last 7 days" : "Earlier";
}
