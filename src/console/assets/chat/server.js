// Everything that the chat page asks AMC for. What AMC answers comes back as data, a refusal is thrown with its `code`.
import { apiGet, apiNativeRequest, getCurrentUser, withBase } from "../api.js";
import { PLAN } from "./ais.js";

const CHATS = "/api/v1/native-tasks", ABOUT = "/api/v1/about-you", AGENT = "agentId=default";
const TRIES = 4, FIRST_WAIT = 300; // milliseconds
let proof = "";

/** What AMC can do now. With it comes the proof that every change from this page carries. */
export async function options() {
  const data = await apiNativeRequest(`${CHATS}/options?${AGENT}`);
  checkSession(data);
  proof = data.nativeCsrfToken;
  return data;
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

/* ---- chats ---- */

export const chats = async () => (await apiNativeRequest(`${CHATS}?${AGENT}`)).tasks;

/** One chat with its words. While an answer is written the record moves, and AMC then says: read again. */
export async function read(id, tries = 0) {
  try {
    if (!/^[a-zA-Z0-9_-]{8,128}$/.test(id)) throw Object.assign(new Error("Unknown chat."), { status: 404 });
    const chat = await apiNativeRequest(`${CHATS}/${id}?${AGENT}&cursor=0`, { signal: AbortSignal.timeout(15000) });
    if (chat.task.history?.status === "unavailable") {
      throw Object.assign(new Error("AMC cannot check the record of this chat. Open it again."),
        { status: 409, code: "NATIVE_EVIDENCE_UNAVAILABLE" });
    }
    return chat;
  } catch (error) {
    if (error?.code !== "NATIVE_EVIDENCE_UNAVAILABLE" || tries >= TRIES) throw error;
    await new Promise((done) => setTimeout(done, FIRST_WAIT * 2 ** tries));
    return read(id, tries + 1);
  }
}

export const begin = (body) => change(CHATS, { agentId: "default", ...body });
/** turn, cancel, release, resume, verify, archive, fork, forget: all of them name the state that the page has seen. */
export const act = (task, name, more) => change(`${CHATS}/${task.taskId}/${name}`, { expectedRevision: task.revision, ...more });
export const rename = (task, title) => change(`${CHATS}/${task.taskId}/title`, { title });
export const rows = async (id) => (await apiNativeRequest(`${CHATS}/${id}/timeline?${AGENT}`)).events;
export const liveAddress = (id) => withBase(`${CHATS}/${id}/live?${AGENT}`);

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
  if (provider !== PLAN) return keys("models", { provider });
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

/** The lines about the person that went along with the last answer. */
export const used = (id, turn) => maybe("about", async () => {
  const { turns } = await apiNativeRequest(`${ABOUT}/used?chat=${id}`);
  return turns.find((one) => one.turn === turn)?.lines ?? [];
}, []);
/** Tells AMC which button was pressed. It can answer with one question. A press is never worth an error message. */
export const signal = (name, id) => maybe("about", async () => (await change(`${ABOUT}/signals`, { signal: name, chat: id })).ask, null);
export const answerAsk = (id, body) => change(`${ABOUT}/asked/${id}`, body);
export const forgetLine = (id) => change(`${ABOUT}/lines/${id}`, {}, "DELETE");
export const skills = () => maybe("skills", async () =>
  (await apiNativeRequest("/api/v1/skills")).skills.filter(({ state }) => state === "ready"), []);
