// How a question goes out. Nothing that a person typed is ever lost: a question that did not arrive stays in the chat with
// the words that help, and it is kept for a reload and for a sign-in.
import { composeNativeTaskInput } from "../nativeTaskSubmission.js";
import { madeUp, nameOf, offerOf, remember, same, sees } from "./ais.js";
import { keepDraft, write } from "./bar.js";
import { NO_COPY, endedBadly, kindOf } from "./fails.js";
import { address, catchUp, failOf, leave, look, now, openChat, put, stateFor } from "./flow.js";
import { firstWords } from "./list.js";
import { writing } from "./live.js";
import { archive, deliver } from "./send.js";
import { act, modelsOf } from "./server.js";
import { turnsOf } from "./turns.js";

/** A number for one question. crypto.randomUUID is missing where a page came over http from another computer. */
export const newNumber = () => crypto.randomUUID?.() ?? "10000000-1000-4000-8000-100000000000".replace(/[018]/g, (digit) =>
  (Number(digit) ^ (crypto.getRandomValues(new Uint8Array(1))[0] & (15 >> (Number(digit) / 4)))).toString(16));

/** Characters that nobody sees, which come along when a person copies from other programs. AMC does not take them. */
const clean = (text) => (text.toWellFormed?.() ?? text).replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, "").trim();
const bytesOf = (text) => new TextEncoder().encode(text).length;

/** The body for the server, or why it cannot go. The words and the files that go out are the ones that stand in the chat. */
export function pack({ can }, text, files, ai) {
  if (files.some(({ type }) => type === "image") && sees(can, ai).length === 0) {
    return { no: `${nameOf(ai)} cannot see pictures. Take the picture out, or choose another AI.` };
  }
  try {
    return { body: composeNativeTaskInput(text, files, offerOf(can, ai)?.input ?? null, can.limits.maxPromptBytes) };
  } catch {
    return { no: "The files are too large for one message. Take one out, or send a smaller part." };
  }
}

/** The usual AI of a company, when a person never chose one. Only an owner may ask for the list. */
export async function withModel(ai) {
  if (ai.model || madeUp(ai)) return ai;
  const { models, suggested } = await modelsOf(ai.provider);
  const { id: model, name, leaves, pictures } = models.find(({ id }) => id === suggested) ?? models[0];
  return remember({ provider: ai.provider, model, name, leaves, pictures });
}

export function refuse(api, why) {
  api.toast(why, { stay: why.length > 40 });
  document.getElementById("c-in")?.focus();
  return false;
}

/** Why these words cannot go out now, or "". */
function hindrance({ can }, text, { busy, writer }) {
  const most = can.limits.maxPromptBytes, size = bytesOf(text);
  if (!text) return "Write something first.";
  if (busy) return `${nameOf(writer)} is still writing. Your words wait in the field.`;
  return size <= most ? ""
    : `That is too much for one message. Take out about ${Math.ceil((1 - most / size) * 100)} % of it, or send it in parts.`;
}

let last = null; // the question of this window that went out last: AMC gives its files back by name only

/**
 * Asks the chosen AI. The question stands in the chat at once: AMC needs a few seconds to start a chat.
 * @param {object} api
 * @param {string} words
 * @param {object[]} files
 * @param {number} [upTo] how many questions of the chat go along when another AI goes on. Left out: all of them
 * @returns false when nothing went out. Then the words still stand in the field.
 */
export async function ask(api, words, files = [], upTo) {
  const { state } = api, text = clean(words), { ai, open } = state;
  const why = hindrance(state, text, now(state)), { body, no } = why ? { no: why } : pack(state, text, files, ai);
  if (no) return refuse(api, no);
  const told = turnsOf(state.chat?.events ?? [], {});
  const sent = { id: newNumber(), copy: newNumber(), upTo, open, text, files, body, ai, folder: state.folder,
    before: upTo ?? told.length };
  last = sent;
  write("");
  keepDraft(open, "");
  api.draw({ sent, typed: "", fail: null, files: [], fresh: false, used: [], ask: null, next: "", two: null });
  api.say(`${nameOf(ai)} is writing.`);
  await go(api, sent);
  return true;
}

/** One try to bring the question to AMC. The same question can be tried again: it keeps its number. */
async function go(api, sent) {
  leave();
  try {
    const ai = await withModel(sent.ai);
    await arrived(api, { ...sent, ai }, await deliver({ ...sent, words: sent.body, ai }, api.state.chat?.task ?? null));
  } catch (error) {
    await failed(api, sent, kindOf(error, sent.ai), { why: error?.status === 423 || NO_COPY.test(error?.code) ? sentence(error) : "" });
  }
}

const stillHere = ({ state }, sent) => state.sent?.id === sent.id && state.open === sent.open;

async function arrived(api, sent, task) {
  const all = put(api.state.chats, task, sent.open), written = !writing(task);
  // The chat never began. AMC knows this number now, and would only say again that it failed: the next try gets another one.
  if (written && task.history?.status === "not-started") {
    return failed(api, sent, endedBadly(task) ?? "unknown", {}, { ...sent, id: newNumber(), copy: newNumber() });
  }
  if (!stillHere(api, sent)) return api.draw({ chats: all }); // the person reads another chat. This one stands in the list
  const { chat, names, sent: { stop } } = api.state;
  api.draw({
    chats: all, open: task.taskId, chat: { task, events: chat?.events ?? [] }, ai: sent.ai,
    sent: { ...sent, open: task.taskId, there: true, stop },
    names: { ...names, [task.taskId]: names[task.taskId] ?? names[sent.open] ?? firstWords(sent.text) }
  });
  address(task.taskId, "replaceState");
  if (written) await catchUp(api); // the answer ended before AMC could say that it begins
  else if (stop) await halt(api);
}

async function failed(api, sent, kind, more, next = sent) {
  keepDraft(sent.open, sent.text); // for a reload, or when the person has to sign in first
  if (!stillHere(api, sent)) {
    return api.toast(`Your question “${firstWords(sent.text)}” did not arrive. Your words wait in that chat.`, { stay: true });
  }
  if (kind === "window") {
    api.set({ sent: null });
    await openChat(api, sent.open, "replaceState");
    return api.toast("Another window is using this chat. You see now what was said there. Your words wait in the field.", { stay: true });
  }
  const pictures = sent.files.some(({ type }) => type);
  api.draw({ sent: next, fail: failOf(api.state, kind, sent.ai, { ...more, text: sent.text, pictures }), fresh: true });
}

/** The routes for keys write "CODE: sentence". A person gets the sentence. */
const sentence = ({ message }) => message.replace(/^[A-Z0-9_]+: /, "");

/** Stops the answer. What arrived stays. A question that is still on its way is stopped as soon as it arrives. */
export async function halt(api) {
  const { sent, chat } = api.state;
  if (now(api.state).waits && !sent.there) return api.draw({ sent: { ...sent, stop: true } });
  try {
    const task = await act(chat.task, "cancel");
    api.draw({ chat: { ...api.state.chat, task }, halted: task.lastClientRequestId });
  } catch (error) {
    if (error?.status !== 409) throw error; // 409: the answer was complete in the same moment
  }
  look();
}

/* ---- the same question once more ---- */

/** The files of a question that is asked again. After a reload AMC knows only their names. Then the person adds them again. */
function filesOf(turn) {
  const files = last?.text === turn.you ? last.files : [];
  return files.length === turn.files.length + turn.pictures.length ? files : null;
}

/** The last question: { text, files }. lost: files went along, and this window does not have them any more. */
export function question({ state }) {
  const { waits, turns } = now(state), turn = turns.at(-1), files = waits ? state.sent.files : filesOf(turn);
  return { text: waits ? state.sent.text : turn.you, files: files ?? [], lost: files === null };
}

/** Sends the last question again: the same one when it never arrived, else a new one with the same words. */
export async function again(api, ai = api.state.ai) {
  const { state } = api, { sent } = state, view = now(state);
  if (view.waits) return onceMore(api, sent, ai);
  const turn = view.turns.at(-1), files = filesOf(turn), other = !same(ai, view.task);
  if (!files) {
    api.draw({ ai, fail: null });
    write(turn.you);
    return refuse(api, "Add the file again, then send your words. AMC does not keep files for a second try.");
  }
  if (other && view.turns.length === 1) return afresh(api, ai, turn, files);
  api.set({ ai, fail: null });
  return ask(api, turn.you, files, other && turn.n ? turn.n - 1 : undefined);
}

/** A question that never arrived. Another AI gets a number of its own: AMC would take a known one with other facts for a mistake. */
async function onceMore(api, sent, ai) {
  const { body, no } = same(ai, sent.ai) ? sent : pack(api.state, sent.text, sent.files, ai);
  if (no) return refuse(api, no);
  const next = { ...sent, stop: false, ai, body, ...(!same(ai, sent.ai) && { id: newNumber(), copy: newNumber() }) };
  last = next;
  api.draw({ sent: next, ai, fail: null });
  await go(api, next);
  return true;
}

/** Nothing was said in this chat yet. So another AI begins a new one with the question, and the empty chat goes. */
async function afresh(api, ai, { you }, files) {
  const { state } = api, { task } = state.chat;
  leave();
  api.set({ ...stateFor(state, null), ai, folder: state.folder, chats: state.chats.filter(({ taskId }) => taskId !== task.taskId) });
  const went = await ask(api, you, files);
  // When this fails the chat stands in the list again after a reload. Nothing is lost, so nobody has to hear about it.
  if (went) void archive(task).catch(() => undefined);
  return went;
}
