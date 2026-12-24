// Everything that the chat page asks AMC for. What AMC answers comes back as data, a refusal is thrown with its `code`.
import { apiGet, apiNativeRequest, getCurrentUser, withBase } from "../api.js";
import { owner } from "../self/facts.js";
import { askRecord } from "../evidence/ask.js";
import { PLAN } from "./ais.js";
import { programProblem } from "./programView.js";

import { agent } from "./taskAddress.js";
import { earlierParts, validateNativeTaskPoll } from "./poll.js";
import { joined } from "./turns.js";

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
  const me = getCurrentUser();
  return { ...data, owner: owner(me) && !me.isAdmin };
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
    notice: "A helper needs an account on this computer. Type amc account in the terminal. In the Mac app, choose Keep my work."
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
  return { tasks: [...native, ...(programs.tasks ?? []).map(local)], error: programs.error };
}

// No automatic second attempt, even for an expired proof.
const post = (path, body) => apiNativeRequest(path, { method: "POST", body, nativeCsrfToken: proof });
export const checkProgram = (action, body) => post(PROGRAMS + "/helpers/codex/" + action, body);
export async function programAction(task, action, more = {}) {
  const result = task
    ? await post(programPath(task.taskId) + "/" + action, { expectedRevision: task.revision, ...more })
    : await post(PROGRAMS, { helperId: "codex", ...more });
  return local({ ...task, helperId: "codex", ...result });
}

/* ---- chats ---- */

const belongs = task => task?.agentId === agent() && /^[a-zA-Z0-9_-]{8,128}$/.test(task.taskId)
  && (!task.userId || task.userId === getCurrentUser()?.userId);
export const chats = async (archived = false) =>
  (await apiNativeRequest(`${CHATS}?${AGENT}${archived ? "&includeArchived=true" : ""}`)).tasks.filter(belongs);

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
    if (!/^[a-zA-Z0-9_-]{8,128}$/.test(id)) throw Object.assign(new Error("Unknown chat."), { status: 404 });
    const chat = await apiNativeRequest(`${CHATS}/${id}?${AGENT}&cursor=0`, { signal: AbortSignal.timeout(15000) });
    if (chat.task.history?.status === "unavailable") {
      if (chat.task.history.tooLong) throw Object.assign(new Error(chat.task.history.message), { status: 409, code: "NATIVE_CHAT_TOO_LONG" });
      throw Object.assign(new Error("AMC cannot check the record of this chat. Open it again."),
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

export const begin = (body) => change(CHATS, { ...body, agentId: agent() });
/** turn, cancel, release, resume, verify, archive, fork, forget: all of them name the state that the page has seen. */
export const act = (task, name, more) => change(`${CHATS}/${task.taskId}/${name}?${AGENT}`, { expectedRevision: task.revision, ...more });
export const rename = (task, title) => change(`${CHATS}/${task.taskId}/title?${AGENT}`, { title });
export const rows = async (id) => (await apiNativeRequest(`${CHATS}/${id}/timeline?${AGENT}`)).events;
export const liveAddress = (id) => withBase(id.startsWith("program:") ? programPath(id) + "/live" : `${CHATS}/${id}/live?${AGENT}`);

/* What AMC learns next. These two are the only places that know whether it is there. */

/** Names for chats, and copying the words of a chat to another AI: a chat with a name is the sign that AMC does both. */
export const canMove = (task) => typeof task?.title === "string";
/** Deleting the words of a chat. AMC has to say so in its options. Until then a chat can only leave the list. */
export const canForget = (can) => can.forget === true;

/* ---- keys of AI companies, a ChatGPT plan, and the AIs on this computer ---- */

export const keys = (action, more) => change("/api/v1/a4/connections/keys", { action, ...more });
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
/** Tells AMC which button was pressed. It can answer with one question. A press is never worth an error message. */
export const signal = (name, id) => maybe("about", async () => (await change(`${ABOUT}/signals`, { signal: name, chat: id })).ask, null);
export const answerAsk = (id, body) => change(`${ABOUT}/asked/${id}`, body);
export const forgetLine = (id) => change(`${ABOUT}/lines/${id}`, {}, "DELETE");
export const skills = async () => !owner(getCurrentUser()) ? [] : maybe("skills", async () =>
  (await apiNativeRequest("/api/v1/skills")).skills.filter(({ state }) => state === "ready"), []);
