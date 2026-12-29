// Everything that the chat page asks AMC for. What AMC answers comes back as data, a refusal is thrown with its `code`.
import { apiGet, apiNativeRequest, getCurrentUser, withBase } from "../api.js";
import { readApi } from "../hpKit.js";
import { account, owner } from "../self/facts.js";
import { askRecord } from "../evidence/ask.js";
import { PLAN, updateReads, useAddresses, useNames } from "./ais.js";
import { programProblem } from "./programView.js";

import { agent } from "./taskAddress.js";
import { earlierParts, validateNativeTaskPoll } from "./poll.js";
import { ofPlan } from "./toolPick.js";
import { joined } from "./turns.js";
import { tellWindows } from "./windows.js";

const AGENT = "agentId=" + encodeURIComponent(agent());
const CHATS = "/api/v1/native-tasks", ABOUT = "/api/v1/about-you";
const TRIES = 4, FIRST_WAIT = 300; // milliseconds
let proof = "";

/** What AMC can do now. With it comes the proof that every change from this page carries. */
export async function options() {
  const data = await apiNativeRequest(`${CHATS}/options?${AGENT}`);
  checkSession(data);
  if (data.agentId && data.agentId !== agent()) throw new Error("AMC returned setup for another agent.");
  proof = data.nativeCsrfToken;
  useNames(data.start?.ais);
  useAddresses(data.providers);
  const me = getCurrentUser();
  return ofPlan({ ...data, owner: owner(me) && !me.isAdmin });
}

function checkSession(data) {
  const me = getCurrentUser();
  if (me && me.nativeCsrfToken === data.nativeCsrfToken && (!data.userId || data.userId === me.userId)) return;
  window.dispatchEvent(new Event("amc-session-ended"));
  throw Object.assign(new Error("Sign in again to continue."), { status: 401 });
}

/** A different person may have signed in while this tab slept. Leave the original identity pinned. */
export async function checkVisit() {
  checkSession(await apiGet("/auth/me"));
}

async function change(path, body = {}, method = "POST") {
  const send = () => apiNativeRequest(path, { method, body, nativeCsrfToken: proof });
  try {
    return await send();
  } catch (error) {
    if (error?.code !== "NATIVE_CSRF_REQUIRED") throw error;
    await options(); // A new session must never receive the previous person’s request.
    return send();
  }
}

/** A change of a chat. Other windows with the same chats hear of it. */
async function changeChat(path, body) {
  const done = await change(path, body);
  tellWindows();
  return done;
}

/* ---- Personal programs. Only page-local IDs carry the prefix, including drafts and the open chat. ---- */
const PROGRAMS = "/api/v1/program-chats";
const local = task => ({ ...task, taskId: "program:" + task.taskId });
export const rawId = id => id.replace(/^program:/, "");
const programPath = id => {
  if (!/^program:[a-f0-9]{64}$/.test(id)) throw new Error("Unknown helper chat.");
  return PROGRAMS + "/" + rawId(id);
};
const eligible = me => !me?.thisComputer && me?.roles?.some(role => role === "OWNER" || role === "OPERATOR");

export async function discover(me) {
  if (agent() !== "default") return { notice: "Helpers use personal chats. Open Chat without an agent to use one." };
  if (me?.thisComputer && !me.account) return {
    notice: "A helper needs an account on this computer.", account: true
  };
  if (!eligible(me)) return { notice: programProblem({ code: "PERSON_ONLY" }) };
  try {
    return await apiNativeRequest(PROGRAMS + "/helpers", { signal: AbortSignal.timeout(10000) });
  } catch (error) {
    if (error.code === "PERSON_ONLY" && !owner(me)) return { notice: "This AMC has several accounts. Then only an owner can use a helper." };
    return { notice: error.code === "HTTP_ERROR" ? "AMC could not check the helpers on this computer." : programProblem(error) };
  }
}

export async function allChats(me, archived = false) {
  const [native, programs] = await Promise.all([chats(archived), agent() === "default" && eligible(me)
    ? apiNativeRequest(PROGRAMS, { signal: AbortSignal.timeout(10000) }).catch(error => ({ error })) : { tasks: [] }]);
  return { tasks: [...native, ...(programs.tasks ?? []).map(local), ...ofTerminal], error: programs.error };
}
/** What the list says when AMC could not read the helper chats. A person who may not have one hears nothing. */
export const unreadHelpers = error => error?.code === "HISTORY_UNAVAILABLE" ? programProblem(error)
  : error && ![403, 404].includes(error.status) ? "AMC could not read your helper chats." : "";

/* ---- chats that were begun in the terminal. This page reads them. To go on, AMC copies one into a new chat ---- */
const TERMINAL = "/api/v1/chats/terminal";
/** The number of a terminal chat is the number of its session. A chat of the browser has a longer one. */
const isOfTerminal = id => /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(id);
let ofTerminal = []; // AMC reads the whole record for this list, so the page asks once per set of rules
/** `terminal` says how it stands there: open, busy, stopped or closed. */
const terminalTask = ({ number, name, ai, at, messages, state }) => ({ taskId: number, terminal: state, title: name, provider: ai?.provider ?? "",
  model: ai?.model ?? null, state: "terminal", revision: messages, updatedAt: at, tools: "none", history: { status: "authenticated" }, agentId: agent() });
export async function terminalChats(current) {
  const { chats: rows, notes, readFolders } = await apiNativeRequest(`${TERMINAL}?${AGENT}`);
  const tasks = rows.map(terminalTask);
  if (current()) ofTerminal = tasks;
  return { tasks, notes, readFolders };
}
async function readTerminal(id) {
  const { chat, events, droppedEvents, memory } = await apiNativeRequest(`${TERMINAL}/${id}?${AGENT}`);
  const task = { ...terminalTask(chat), droppedEvents, ...(memory && { memory }) };
  ofTerminal = ofTerminal.map(one => one.taskId === id ? task : one);
  return { task, events };
}
export async function goOnHere(id, clientRequestId) {
  const task = await changeChat(`${TERMINAL}/${id}/go-on?${AGENT}`, { clientRequestId });
  if (task.state !== "failed") ofTerminal = ofTerminal.filter(one => one.taskId !== id);
  return task;
}

// No automatic second attempt, even for an expired proof.
const post = (path, body) => apiNativeRequest(path, { method: "POST", body, nativeCsrfToken: proof });
export const checkProgram = (action, body) => post(PROGRAMS + "/helpers/codex/" + action, body);
export async function programAction(task, action, more = {}) {
  const result = task
    ? await post(programPath(task.taskId) + "/" + action, { expectedRevision: task.revision, ...more })
    : await post(PROGRAMS, { helperId: "codex", ...more });
  tellWindows();
  return local({ ...task, helperId: "codex", ...result });
}

/* ---- chats ---- */

const mine = task => /^[a-zA-Z0-9_-]{8,128}$/.test(task?.taskId) && (!task.userId || task.userId === getCurrentUser()?.userId);
const belongs = task => task?.agentId === agent() && mine(task);
/** Chat without an agent lists the person's chats with their agents too. AMC gives a person no chat of somebody else. */
const EVERY = agent() === "default" ? "&everyAgent=true" : "";
let withAgents = []; // as the page saw them last. Each one opens on the page of its agent, so nothing else here works with them.
export const chatsWithAgents = () => withAgents;
export const chats = async (archived = false) => {
  const { tasks } = await apiNativeRequest(`${CHATS}?${AGENT}${EVERY}${archived ? "&includeArchived=true" : ""}`);
  withAgents = tasks.filter(task => task.agentId !== agent() && mine(task) && !task.trial);
  return tasks.filter(belongs);
};

/** How the person sorts the list (marks.js). */
export const chatMarks = () => apiNativeRequest(`/api/v1/chats/marks?${AGENT}`, { signal: AbortSignal.timeout(10000) });
/** Finds words in what was said (finder.js). They go in the body, so that they stand in no address. */
export const searchSaid = (words, after) => change(`/api/v1/chats/search?${AGENT}${EVERY}`, { words, after });
export const keepMarks = (changes) => changeChat("/api/v1/chats/marks", { chats: changes });
/** All of a result of which the chat holds the beginning and the end: { text, bytes }. */
export const wholeResult = (id, locator) => apiNativeRequest(`${CHATS}/${id}/output?${AGENT}&locator=${encodeURIComponent(locator)}`, { signal: AbortSignal.timeout(30000) });

/** The names of the files that a message can name, in the folder or in this copy of it. The whole list at once: a search at each letter would walk through the folder again. */
export const fileNames = (copy) => apiNativeRequest(`${CHATS}/files?${AGENT}${copy ? `&copy=${encodeURIComponent(copy)}` : ""}`, { signal: AbortSignal.timeout(20000) });

export const nextAi = id => apiNativeRequest(`${CHATS}/${id}/next?${AGENT}`, { signal: AbortSignal.timeout(15000) });

export function chatDraft(id, agentId = agent()) {
  if (!/^[a-zA-Z0-9_-]{8,128}$/.test(id)) throw new Error("Open the chat again.");
  return apiNativeRequest(`${CHATS}/${id}/draft?agentId=${encodeURIComponent(agentId)}`, { signal: AbortSignal.timeout(15000) });
}

/** While an answer is written only what is new comes over, because a long chat can have some megabytes. Null: read all of it. */
async function readNew(id, have) {
  const from = have?.events.at(-1)?.cursor;
  if (!from || have.task.taskId !== id || id.startsWith("program:")) return null;
  try {
    const raw = await apiNativeRequest(`${CHATS}/${id}?${AGENT}&cursor=${from}`, { signal: AbortSignal.timeout(15000) });
    if (!belongs(raw.task) || !["running", "cancel-requested"].includes(raw.task.state) || raw.task.firstCursor > from + 1) return null;
    const { task, events } = validateNativeTaskPoll(raw, { taskId: id, agentId: agent(), revision: have.task.revision }, from);
    return { ...have, task, events: events.length ? [...have.events, ...events] : have.events };
  } catch { return null; } // the whole reading says what is wrong
}
/** The part of a chat before this position: { events, more }. */
export const earlierPart = async (task, before) =>
  earlierParts(await apiNativeRequest(`${CHATS}/${task.taskId}?${AGENT}&before=${before}`, { signal: AbortSignal.timeout(30000) }), task, before);

const memoryPath = (task) => `${CHATS}/${task.taskId}/memory?${AGENT}`;
/** The size of each part that the AI remembers of a chat: { parts }. */
export const partsOfMemory = (task) => apiNativeRequest(memoryPath(task), { signal: AbortSignal.timeout(30000) });
/** The words of one short form: { words }. */
export const shortForm = (task, id) => apiNativeRequest(`${memoryPath(task)}&short=${encodeURIComponent(id)}`, { signal: AbortSignal.timeout(30000) });

/** One chat with its words, and `have`: what the page has of it already. While an answer is written the record moves, and AMC then says: read again. */
export async function read(id, tries = 0, have = null) {
  const added = tries === 0 && await readNew(id, have);
  if (added) return added;
  try {
    if (id.startsWith("program:")) {
      const chat = await apiNativeRequest(programPath(id) + "?cursor=0", { signal: AbortSignal.timeout(15000) });
      return { ...chat, task: local(chat.task) };
    }
    if (isOfTerminal(id)) return await readTerminal(id);
    if (!/^[a-zA-Z0-9_-]{8,128}$/.test(id)) throw Object.assign(new Error("Unknown chat."), { status: 404 });
    const chat = await apiNativeRequest(`${CHATS}/${id}?${AGENT}&cursor=0`, { signal: AbortSignal.timeout(15000) });
    if (chat.task.history?.status === "unavailable") {
      if (chat.task.history.tooLong) throw Object.assign(new Error(chat.task.history.message), { status: 409, code: "NATIVE_CHAT_TOO_LONG" });
      throw Object.assign(new Error("AMC cannot check the record of this chat. Open it again. If that does not help, amc session check in a terminal shows what is wrong and what you can do."),
        { status: 409, code: "NATIVE_EVIDENCE_UNAVAILABLE" });
    }
    if (chat.task.taskId !== id || (chat.task.agentId ?? "default") !== agent() || chat.task.userId && chat.task.userId !== getCurrentUser()?.userId) throw new Error("This chat does not match.");
    if (chat.task.tools === "workspace" || chat.task.tools === "web" || chat.task.trial || chat.task.queue || chat.task.history?.backend) {
      if (!belongs(chat.task)) throw new Error("This chat does not match.");
      return joined(have, validateNativeTaskPoll(chat, { taskId: id, agentId: agent(), revision: 0 }, 0));
    }
    return chat;
  } catch (error) {
    if (error?.code !== "NATIVE_EVIDENCE_UNAVAILABLE" || tries >= TRIES) throw error;
    await new Promise((done) => setTimeout(done, FIRST_WAIT * 2 ** tries));
    return read(id, tries + 1, have);
  }
}

export const begin = (body) => changeChat(CHATS, { ...body, agentId: agent() });
/** turn, cancel, release, resume, verify, archive, fork: all of them name the state that the page has seen. */
export const act = (task, name, more) => changeChat(`${CHATS}/${task.taskId}/${name}?${AGENT}`, { expectedRevision: task.revision, ...more });
export const rename = (task, title) => changeChat(`${CHATS}/${task.taskId}/title?${AGENT}`, { title });
/** The rows of the record of a chat, and what the whole chat cost: { events, cost }. answer: the end of one answer. Then
 *  `thoughts` says what the AI was thinking before it: { text, cut, gone }. */
export const rows = (id, answer) => apiNativeRequest(`${CHATS}/${id}/timeline?${AGENT}${answer ? `&answer=${answer}` : ""}`);
export const liveAddress = (id) => withBase(id.startsWith("program:") ? programPath(id) + "/live" : `${CHATS}/${id}/live?${AGENT}`);

/* What AMC learns next. These two are the only places that know whether it is there. */

/** Names for chats, and copying the words of a chat to another AI: a chat with a name is the sign that AMC does both. */
export const canMove = (task) => typeof task?.title === "string" && !task.terminal;
/** Deleting the words of a chat. Only an account on this computer can do it, the one that also keeps the order of the list. */
export const canForget = (sorted) => sorted?.here !== true;
/** What the person has to know first, or a refusal. Nothing changes yet. */
export const askDeletion = (id) => apiNativeRequest(`/api/v1/chats/${id}/delete-words?${AGENT}`);
export const deleteWords = (id) => changeChat(`/api/v1/chats/${id}/delete-words?${AGENT}`, { confirmed: true });

/** The whole chat with every word, as `amc session export` writes it: { text, fingerprint, cut, missing }. */
export const chatFile = (id, as) => apiNativeRequest(`/api/v1/chats/${id}/page?${AGENT}&as=${as}`);
/** The signed record without the words. The check takes it only in exactly this form. */
export async function signedRecord(session) {
  const record = await apiGet(`/api/v1/evidence/sessions/${encodeURIComponent(session)}/export?format=json`);
  return { text: JSON.stringify(record, null, 2), fingerprint: record.monitorKeyFingerprint };
}

/* ---- keys of AI companies, a ChatGPT plan, and the AIs on this computer ---- */

export async function keys(action, more) {
  const result = await change("/api/v1/a4/connections/keys", { action, ...more });
  if (action === "programs" && result.programs) updateReads(result.programs);
  if (action === "models") updateReads([{ provider: more.provider, models: result.models }]);
  return result;
}
/** One picture from OpenAI: { data, sha256, width, height, usd, record }. */
export const makePicture = (wish) => change("/api/v1/a4/connections/picture", { ...wish, agentId: agent() });
export const plan = (action, more) => change("/api/v1/a4/connections/chatgpt", { action, ...more });

/** The AIs of a company, of a program on this computer, or of the plan: { models: [{ id, name, … }], suggested }. */
export async function modelsOf(provider) {
  if (provider !== PLAN) return keys("models", { provider: provider === "openai-responses" ? "openai" : provider });
  const { models } = await plan("models");
  if (!models?.length) throw Object.assign(new Error("Sign in to ChatGPT first."), { status: 409, code: "A4_CHATGPT_SIGN_IN" });
  return { models, suggested: models[0].id };
}

/* ---- what AMC knows about the person, and the skills. An AMC without them answers 404: then the page shows nothing ---- */

const missing = new Set();
async function maybe(part, work, otherwise) {
  if (getCurrentUser()?.thisComputer || missing.has(part)) return otherwise;
  try {
    return await work();
  } catch (error) {
    if (error?.status === 404 && !error.code?.startsWith("CHAT_")) missing.add(part);
    return otherwise;
  }
}

/** Only the record, not the time the chat was last opened or sealed, dates an older reply. */
export const recordedAt = async id => (await askRecord(id)).record.at;

/** The lines about the person that went along with the last answer. */
export const used = (id, turn) => maybe("about", async () => {
  const { turns } = await apiNativeRequest(`${ABOUT}/used?chat=${id}`);
  return turns.find((one) => one.turn === turn)?.lines ?? [];
}, []);
/** What the AI was told for one question of a chat, counted from 1. The error of a refusal is for the person. */
export const toldFor = (id, question) => apiNativeRequest(`/api/v1/told?chat=${id}&question=${question}`);
/** Tells AMC which button was pressed. It can answer with one question. A press is never worth an error message. */
/** The questions that this person keeps. They can hold private words, so they never go into the storage of this browser. */
const QUESTIONS = "start.questions";
/** AMC opens this page and gives its words. `most`: how many bytes fit. */
export const openPage = (address, most) => change(`${CHATS}/open-page`, { address, agentId: agent(), ...(most && { most }) });
/** What goes along of a PDF for an AI that takes none: { pages, read, text }, or { pages, read, pictures } for a scan. AMC keeps nothing of it. */
export const pdfWords = (data, pictures) => change(`${CHATS}/pdf-words`, { data, agentId: agent(), ...(pictures && { pictures }) });
/** Changes one setting that counts for everybody here. Only an owner can: AMC signs its file. `next` gets the value of now. */
export async function signKept(id, next) {
  const kept = await readApi("/api/v1/policy/settings"), one = kept.settings.find((row) => row.id === id), { seen, problem } = kept.files.find(({ file }) => file === one.file);
  if (seen === null) throw new Error(problem);
  await change("/api/v1/policy/settings", { values: { [id]: next(one.value) }, seen, confirmed: true });
}
export const keptQuestions = async () => (await apiNativeRequest("/api/v1/settings")).settings.find(({ id }) => id === QUESTIONS)?.value ?? [];
export const keepQuestions = (list) => change("/api/v1/settings", { values: { [QUESTIONS]: list.length > 0 ? list : null } }, "PATCH");
export const signal = (name, id) => maybe("about", async () => (await change(`${ABOUT}/signals`, { signal: name, chat: id })).ask, null);
/** The AIs of the person, first one first. `was`: the order that this page has read. */
export const saveOrder = (was, is) => change(ABOUT, { order: { was, is } }, "PATCH");
/** Which of two answers the person took, for "Which AI works best for me?" on Connections. */
export const tookAnswer = async (took, left) => account(getCurrentUser()) ? change(`${ABOUT}/ais`, { took, left }) : null;
export const myAis = () => apiNativeRequest(`${ABOUT}/ais`);
export const answerAsk = (id, body) => change(`${ABOUT}/asked/${id}`, body);
export const forgetLine = (id) => change(`${ABOUT}/lines/${id}`, {}, "DELETE");
/** The set-ups that a chat can start with. An owner makes them on the page Agents. */
export const setups = () => maybe("setups", async () => (await apiNativeRequest("/api/v1/setups")).setups, []);

/** One sentence that the person told an AI in a chat: for every chat, or for the folder. The error of a refusal is for the person. */
export const rememberThis = (text) => change(`${ABOUT}/lines`, { text });
export const rememberHere = (text) => change("/api/v1/instructions/lines", { text });
export const skills = async () => !owner(getCurrentUser()) ? [] : maybe("skills", async () =>
  (await apiNativeRequest("/api/v1/skills")).skills.filter(({ state }) => state === "ready"), []);
