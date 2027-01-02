// How a question goes out. Nothing that a person typed is ever lost: a question that did not arrive stays in the chat with
// the words that help, and it is kept for a reload and for a sign-in.
import { ALONE_TEXT_BYTES, composeNativeTaskInput, NATIVE_TEXT_ATTACHMENT_LIMIT } from "../nativeTaskSubmission.js";
import { admit, capture, reconcile } from "./admission.js";
import { inKB, RESTS, roomFor, searchRules, setupProblem, withWork } from "./setup.js";
import { forNew, madeUp, nameOf, noPdf, offerOf, PDF, PROGRAMS, readsPdf, recall, remember, same, sees } from "./ais.js";
import { draft, field, keepDraft, write } from "./bar.js";
import { endedBadly, kindOf } from "./fails.js";
import { address, catchUp, failOf, leave, look, now, openChat, put, stateFor, setupAi, takeRules } from "./flow.js";
import { notPrivate } from "./private.js";
import { wholeSent, withWhole } from "./forThisChat.js";
import { firstWords } from "./list.js";
import { writing } from "./live.js";
import { unnote } from "../look/noted.js";
import { pinAlong } from "./marks.js";
import { askProgram, stopProgram } from "./program.js";
import { confirmControl } from "./record.js";
import { dropChoices } from "./kept.js";
import { archive, deliver, tuned, webMoves } from "./send.js";
import { act, modelsOf, options, read } from "./server.js";
import { goesWithout, takeAlong } from "./servers.js";
import { carried, chosenFor, fitTo, uncounted } from "./tune.js";
import { along, startsOver, turnsOf, wordsOnly } from "./turns.js";
import { afterPlan, hasWay, wayFor } from "./ways.js";
import { moveList, wentOut } from "./waiting.js";

/** A number for one question. crypto.randomUUID is missing where a page came over http from another computer. */
export const newNumber = () => crypto.randomUUID?.() ?? "10000000-1000-4000-8000-100000000000".replace(/[018]/g, (digit) =>
  (Number(digit) ^ (crypto.getRandomValues(new Uint8Array(1))[0] & (15 >> (Number(digit) / 4)))).toString(16));

/** Characters that nobody sees, which come along when a person copies from other programs. AMC does not take them. */
export const clean = (text) => (text.toWellFormed?.() ?? text).replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, "").trim();
const bytesOf = (text) => new TextEncoder().encode(text).length;

/** Why these words are too many for one message, or "". In a folder there is a better way: the AI reads a file in parts. */
function tooMany(state, size) {
  const most = roomFor(state);
  return size <= most ? "" : `This message has ${inKB(size)} of words. Up to ${inKB(most)} fit${
    most === ALONE_TEXT_BYTES ? " when AMC keeps working after you leave" : ""}. ${state.chat?.task?.tools === "workspace" || state.folder
    ? "Put the text as a file into the folder of this chat and name it here. The AI then reads it in parts." : "Send the rest in a second message."}`;
}

/** The body for the server, or why it cannot go. The words and the files that go out are the ones that stand in the chat. */
export function pack(state, text, files, ai) {
  const { can } = state, texts = files.filter(({ type }) => !type);
  if (texts.length > NATIVE_TEXT_ATTACHMENT_LIMIT) return { no: `Up to ${NATIVE_TEXT_ATTACHMENT_LIMIT} files fit into one message. Take some out.` };
  const pdf = files.some(({ mimeType }) => mimeType === PDF);
  if (pdf && !readsPdf(can, ai)) return { no: `${noPdf(can, ai)} Take the PDF out, or choose another AI.` };
  if (pdf && files.some(({ type }) => type === "audio")) return { no: "A PDF and a sound do not fit into one message. Send them one after the other." };
  if (files.some(({ type, mimeType }) => type === "image" && mimeType !== PDF) && sees(can, ai).length === 0) {
    return { no: `${nameOf(ai)} cannot see pictures. Take the picture out, or choose another AI.` };
  }
  const seen = files.filter(({ type }) => type === "image"), size = seen.reduce((sum, { bytes }) => sum + bytes, 0), room = offerOf(can, ai)?.input;
  if (seen.length > room?.maxImages) return { no: `Twenty pictures${pdf ? " and PDFs" : ""} are the most for one message.` };
  if (size > room?.maxImagesBytes) return { no: `${pdf ? "These files" : "These pictures"} have ${inKB(size)} together. ${inKB(room.maxImagesBytes)} fit into one message. Send the others in a second one.` };
  try {
    return { body: composeNativeTaskInput(text, files, offerOf(can, ai)?.input ?? null, roomFor(state)) };
  } catch {
    return { no: tooMany(state, texts.reduce((sum, { bytes }) => sum + bytes, bytesOf(text))) || "The files are too large for one message. Take one out, or send a smaller part." };
  }
}

/** The usual AI of a company, when a person never chose one. Only an owner may ask for the list. */
export async function withModel(ai, can) {
  if (ai.model || madeUp(ai)) return ai;
  const { models, suggested } = await modelsOf(ai.provider);
  const { id: model, name, leaves, pictures, reads } = models.find(({ id }) => id === suggested) ?? models[0];
  return remember(forNew(can, { provider: ai.provider, model, name, leaves, pictures, reads }));
}

export function refuse(api, why) {
  api.toast(why, { stay: why.length > 40 });
  document.getElementById("c-in")?.focus();
  return false;
}

/** What AMC remembers while the AI plans: the work after the plan asks before every step again. */
const beforeOf = (state, way) => (way === "plan" ? afterPlan(state) : undefined);

/** Why these words cannot go out now, or "". */
function hindrance(state, text, { busy, writer }) {
  if (!text) return "Write something first.";
  return busy ? `${nameOf(writer)} is still writing. Your words wait in the field.` : tooLong(state, text);
}

/** The same for words that wait. */
export const tooLong = (state, text) => tooMany(state, bytesOf(text));

let last = null; // the question of this window that went out last: AMC gives its files back by name only
/** { open, taskId }: the chat that it was asked in, and the one that it went into. */
export const lastQuestion = () => last;

/**
 * Asks the chosen AI. The question stands in the chat at once: AMC needs a few seconds to start a chat.
 * @param {object} api
 * @param {string} words
 * @param {object[]} files
 * @param {number} [upTo] how many questions of the chat go along when another AI goes on. Left out: all of them
 * @param {boolean} [wish] one of the wishes under an answer
 * @param {boolean} [byItself] nobody pressed now: the question waited until the AI was free, or this page asks it for the person
 * @param {boolean} [changed] an earlier question in other words. The words before it go into a new chat, and the old chat stays
 * @param {boolean} [keepField] the question came from outside the field, even if the person typed the same words again
 * @returns false when nothing went out. Then the words still stand in the field. With byItself they stay with who sent them.
 */
export async function ask(api, words, files = [], upTo, wish = false, byItself = false, changed = false, keepField = false) {
  // Sending is the press that lets a resting chat go on. When AMC refuses, the state says why, and nothing goes out.
  // A message with another way starts the program anew by itself, so it needs no start before that. For a question that nobody
  // pressed for this page presses nothing: AMC starts the chat for it, unless its person paused it (src/studio/nativeTaskPause.ts).
  const view = now(api.state), chat = view.task, way = wayFor(view), newWay = hasWay(view) && way !== chat?.way;
  if (byItself && chat?.pausedByPerson) return staysPaused(api);
  if (clean(words) && !byItself && !api.state.ai?.helperId && !(chat && newWay) && setupProblem(api.state) === RESTS) await confirmControl("resume", null, api);
  const { state } = api, asked = clean(words), { ai, open } = state, text = ai?.helperId ? asked : withWhole(asked, clean);
  if (state.pending || state.steering || state.readOnly) return false;
  const why = hindrance(state, text, now(state)) || (!ai?.helperId && setupProblem(state).replace(RESTS, byItself || chat && newWay ? "" : "AMC could not let this chat go on. Use More to check the record."));
  if (why) return refuse(api, why);
  if (ai?.helperId) return askProgram(api, text, clean(field().value) === text);
  const { body, no } = pack(state, text, files, ai);
  if (no) return refuse(api, no);
  const told = turnsOf(state.chat?.events ?? [], {});
  const sent = { id: newNumber(), copy: newNumber(), upTo, byItself, ...(changed && { beside: true }), open, text, files, body, ai, web: state.web, folder: state.folder, settings: state.settings, tune: state.tune, servers: state.servers, setup: state.chat ? null : state.setup, way, wayBefore: beforeOf(state, way), newWay,
    before: upTo ?? told.length };
  // A wish under an answer can be pressed while another question is still in the field. A question that nobody pressed for leaves the field alone.
  const typed = field()?.value ?? "", sending = !keepField && !byItself && clean(typed) === asked;
  if (sending) write("");
  if (text !== asked) wholeSent();
  keepDraft(open, [text, !sending && typed].filter(Boolean).join("\n\n"));
  wentOut(open, sent.id);
  api.draw({ sent, wishId: wish ? sent.id : null, notice: "", typed: sending ? "" : typed, fail: null, files: sending ? [] : state.files,
    fresh: false, used: [], ask: null, next: "", two: null, change: null });
  api.say(`${nameOf(ai)} is writing.`);
  return await go(api, sent) !== false;
}

/** One try to bring the question to AMC. The same question can be tried again: it keeps its number and its tool programs.
 *  False: its person paused the chat, and nobody pressed for this question. */
async function go(api, sent) {
  leave();
  try {
    const ai = await withModel(sent.ai, api.state.can);
    if (!stillHere(api, sent)) return;
    if (api.state.sent.stop) {
      const typed = [sent.text, field()?.value].filter(Boolean).join("\n\n");
      keepDraft(sent.open, typed);
      write("");
      api.draw({ typed, files: [...sent.files, ...api.state.files], sent: null });
      api.say("Stopped before sending.");
      return;
    }
    const before = api.state.chat?.task;
    if (!before && !setupAi(api.state)) {
      // The local program may have reported a new limit since the person chose this AI.
      const saved = Object.hasOwn(PROGRAMS, ai.provider) && recall().find(one => same(one, ai));
      remember(saved ? { ...ai, reads: saved.reads } : ai, false);
    }
    if (!before && !sent.mcp) sent = { ...sent, mcp: await takeAlong(api, { ...sent, ai }) };
    if (!stillHere(api, sent)) return;
    const exact = (sent.folder || api.state.work || withWork(before)) && (!before || sent.upTo === undefined && same(ai, before) && !webMoves(sent.web, before) && !tuned(sent.tune));
    const search = before ? null : searchRules(api.state.can, ai, sent.web);
    // With a changed question only what stands before it goes along: its words, and never the later steps.
    const goes = before && sent.beside ? (wordsOnly(turnsOf(api.state.chat.events, before).filter(({ n }) => n <= sent.upTo)) ? "words" : "written") : before && along({ task: before, turns: turnsOf(api.state.chat.events, before) }, ai, sent.upTo);
    const chosen = { ...sent, ai, search, goes, tune: before ? sent.tune : await chosenFor({ ...sent, search }, ai) };
    if (!stillHere(api, sent)) return;
    if (!sent.uncounted && !(before && same(ai, before)) && await uncounted(chosen, ai)) return failed(api, sent, "uncounted", {}, { ...sent, uncounted: true });
    if (exact) api.set({ sent: { ...api.state.sent, ai } });
    const task = exact ? await admit(api, chosen, capture(chosen, ai, before))
      : await deliver({ ...chosen, words: sent.body }, before ?? null);
    if (task && !api.state.signedOut) await arrived(api, chosen, task);
  } catch (error) {
    if (goesWithout(error, sent) && stillHere(api, sent)) {
      api.toast(`Your question goes out without tool programs. ${sentence(error)}`, { stay: true });
      return go(api, { ...sent, mcp: { names: [] } });
    }
    if (error?.code === PAUSED) return takenBack(api, sent);
    if (error?.code === "NATIVE_SCOPE_CHANGED") return underNewRules(api, sent, error);
    await failed(api, sent, kindOf(error, sent.ai), { why: error?.message && sentence(error) });
  }
}

const stillHere = ({ state }, sent) => state.sent?.id === sent.id && state.open === sent.open;

/** AMC refuses what nobody pressed for, as long as the person keeps the chat paused (src/studio/nativeTaskPause.ts). */
const PAUSED = "NATIVE_CHAT_PAUSED";
const staysPaused = (api) => { api.say("You paused this chat, so AMC sent nothing."); return false; };
/** The person paused the chat elsewhere, and this page knows it from now on. The question goes back to who sent it, so nothing of it waits as a draft. */
function takenBack(api, sent) {
  const here = stillHere(api, sent), { chat } = api.state;
  if (here || draft(sent.open) === sent.text) keepDraft(sent.open, here ? field()?.value ?? "" : "");
  if (!here) return false;
  api.draw({ sent: null, chat: { ...chat, task: { ...chat.task, pausedByPerson: true } } });
  return staysPaused(api);
}

/** The rules of the folder are other ones than this page knew. It reads them first, so that the card can say how the words go out. */
async function underNewRules(api, sent, error) {
  const can = await options().catch(() => null), chat = can && api.state.chat && await read(sent.open).catch(() => null), begun = Boolean(api.state.chat);
  if (!can || begun && !chat) return failed(api, sent, "folder", { why: sentence(error) });
  if (!stillHere(api, sent)) return failed(api, sent, "newRules", {});
  // Tools and checks that the person chose from the old list are looked at by AMC again, and it knows this number already. When none
  // of these tools is left, the chat does not begin with all the others: the person chooses the folder again.
  const { toolNames, validation, ...settings } = sent.settings ?? {}, left = toolNames?.filter((name) => can.scope?.chatTools?.includes(name));
  const folder = !begun && sent.folder && can.scope?.ready && left?.length !== 0 ? can.scope.digest : null;
  takeRules(api, can);
  api.set(begun ? { chat } : { folder });
  if (!begun && !folder) return failed(api, sent, "folder", { why: sentence(error) });
  return failed(api, sent, "newRules", { begun }, begun ? sent : { ...sent, id: newNumber(), copy: newNumber(), folder,
    settings: { ...settings, ...(left && { toolNames: left }), ...(validation?.configSha256 === can.validation?.configSha256 && validation && { validation }) } });
}

async function arrived(api, sent, task) {
  const stays = (sent.beside || sent.goes === "written") && task.taskId !== sent.open; // the old chat keeps its steps, so it keeps its place too
  const all = put(api.state.chats, task, stays ? undefined : sent.open), written = !writing(task);
  last = { ...sent, taskId: task.taskId };
  if (sent.open !== "new" && !stays) void pinAlong(api, sent.open, task.taskId);
  if (sent.goes === "whole" && task.stepsStayed) api.toast("AMC could not copy the steps of this chat, so they stayed in the old one. Your questions and the finished answers came along.", { stay: true });
  moveList(sent.open, task.taskId);
  if (sent.open === "new") dropChoices();
  // The chat never began. AMC knows this number now, and would only say again that it failed: the next try gets another one.
  if (written && task.history?.status === "not-started") {
    return failed(api, sent, endedBadly(task) ?? "unknown", { why: task.error }, { ...sent, id: newNumber(), copy: newNumber() });
  }
  const here = stillHere(api, sent), remaining = here ? field()?.value ?? "" : draft(sent.open);
  if (here || remaining === sent.text) keepDraft(sent.open, here && task.taskId === sent.open ? remaining : "");
  if (here && task.taskId !== sent.open) keepDraft(task.taskId, remaining);
  if (!here) return api.draw({ chats: all }); // the person reads another chat. This one stands in the list
  const { chat, names, sent: { stop } } = api.state;
  api.draw({
    ...(stop && { halted: task.lastClientRequestId }), pending: null, checking: false, settings: {}, tune: {}, servers: null, setup: null, ...(sent.way === "small" && { way: undefined }), notice: "", chats: all, open: task.taskId, chat: { task, events: chat?.events ?? [] }, ai: sent.ai,
    sent: { ...sent, open: task.taskId, there: true, stop },
    names: { ...names, [task.taskId]: names[task.taskId] ?? (sent.beside && sent.upTo ? undefined : names[sent.open]) ?? firstWords(sent.text) }
  });
  address(task.taskId, "replaceState");
  if (written) await catchUp(api); // the answer ended before AMC could say that it begins
  else if (stop) await halt(api);
  const { wish } = api.state;
  if (wish?.after !== sent.id) return;
  api.set({ wish: null });
  if (wish.id === "new") notPrivate();
  await openChat(api, wish.id).catch(() => api.toast("AMC could not open the other chat. Press it once more.", { stay: true }));
  if (wish.id === "new" && api.state.open === "new") field()?.focus();
}

async function failed(api, sent, kind, more, next = sent) {
  if (api.state.signedOut) return; // the draft was kept before the request
  if (!stillHere(api, sent)) {
    return api.toast(`Your question “${firstWords(sent.text)}” did not arrive. Your words wait in that chat.`, { stay: true });
  }
  const typed = field()?.value;
  keepDraft(sent.open, [sent.text, typed].filter(Boolean).join("\n\n"));
  if (kind === "window") {
    const files = [...sent.files, ...api.state.files];
    api.set({ sent: null });
    await openChat(api, sent.open, "replaceState");
    if (api.state.open === sent.open) api.draw({ files });
    return api.toast("Another window is using this chat. You see now what was said there. Your words wait in the field.", { stay: true });
  }
  const pictures = sent.files.some(({ type }) => type), pdf = sent.files.some(({ mimeType }) => mimeType === PDF);
  api.draw({ sent: next, wish: null, fail: failOf(api.state, kind, sent.ai, { ...more, text: sent.text, pictures, pdf, programs: sent.mcp?.names.length > 0 }), fresh: true });
}

/** The routes for keys write "CODE: sentence". A person gets the sentence. */
const sentence = ({ message }) => message.replace(/^[A-Z0-9_]+: /, "");

/** Stops the answer. What arrived stays. A question that is still on its way is stopped as soon as it arrives. */
export async function halt(api) {
  if (api.state.readOnly || api.state.pending || api.state.stale || api.state.chat?.task.trial) return;
  if (api.state.chat?.task.helperId) return stopProgram(api);
  const { sent, chat } = api.state;
  if (now(api.state).waits && !sent.there) return api.draw({ sent: { ...sent, stop: true } });
  if (api.state.stopping) return;
  api.draw({ stopping: true, halted: chat.task.lastClientRequestId });
  try {
    const task = await act(chat.task, "cancel");
    unnote(task.taskId);
    if (api.state.open !== chat.task.taskId || api.state.chat.task.revision !== chat.task.revision
      || !writing(api.state.chat.task)) return;
    api.draw({ chat: { ...api.state.chat, task } });
  } catch (error) {
    if (error?.status !== 409) throw error; // 409: the answer was complete in the same moment
  } finally {
    if (api.state.open === chat.task.taskId && api.state.stopping) api.draw({ stopping: false });
  }
  look();
}

/* ---- the same question once more ---- */

/** Whether this window asked the last question of the chat. */
export const askedHere = (task) => Boolean(last && last.taskId === task?.taskId && last.id === task.lastClientRequestId);

/** The files of a question that is asked again. After a reload AMC knows only their names. Then the person adds them again. */
export function filesOf(turn, task) {
  const files = askedHere(task) && last.text === turn.you ? last.files : [];
  return files.length === turn.files.length + turn.pictures.length ? files : null;
}

/** The last question: { text, files }. lost: files went along, and this window does not have them any more. */
export function question({ state }) {
  const { waits, turns } = now(state), turn = turns.at(-1), files = waits ? state.sent.files : filesOf(turn, state.chat?.task);
  return { text: waits ? state.sent.text : turn.you, files: files ?? [], lost: files === null };
}

/** Sends the last question again: the same one when it never arrived, else a new one with the same words. */
export async function again(api, ai = api.state.ai, { changed = false, byItself = false } = {}) {
  const { state } = api, { sent } = state, view = now(state);
  if (view.waits) return onceMore(api, sent, ai);
  const turn = view.turns.at(-1), files = filesOf(turn, view.task), other = changed || !same(ai, view.task);
  if (!files) {
    api.draw({ ai, fail: null });
    write(turn.you);
    return refuse(api, "Add the file again, then send your words. AMC does not keep files for a second try.");
  }
  if (other && startsOver(view, ai)) return afresh(api, ai, turn, files);
  api.set({ ai, fail: null });
  return ask(api, turn.you, files, other && turn.n ? turn.n - 1 : undefined, false, byItself);
}

/** A question that never arrived. With another AI or other settings it gets a number of its own: AMC would take a known one
 *  with other facts for a mistake. The person presses for it now, also when it went out by itself before. */
async function onceMore(api, sent, ai) {
  const { body, no } = same(ai, sent.ai) ? sent : pack(api.state, sent.text, sent.files, ai);
  if (no) return refuse(api, no);
  if (!same(ai, sent.ai)) await fitTo(api, ai).catch(() => undefined); // when AMC is away, sending it says so
  if (!stillHere(api, sent)) return false;
  const { tune, servers, web } = api.state, way = wayFor(now(api.state));
  const known = same(ai, sent.ai) && tune === sent.tune && servers === sent.servers && web === sent.web && way === sent.way;
  const next = { ...sent, stop: false, byItself: false, ai, body, tune, servers, web, way, wayBefore: beforeOf(api.state, way), setup: same(ai, sent.ai) ? sent.setup : null, ...(!known && { id: newNumber(), copy: newNumber(), mcp: undefined }) };
  api.draw({ sent: next, ai, fail: null });
  await go(api, next);
  return true;
}

/** Nothing in this chat can go along. So another AI begins a new one with the question, and the old chat goes. */
async function afresh(api, ai, { you }, files) {
  const { task } = api.state.chat, has = await carried(task, ai).catch(() => ({})), { state } = api;
  if (state.open !== task.taskId) return false;
  leave();
  moveList(task.taskId, "new"); // before the question goes: the person can open another chat meanwhile
  api.set({ ...stateFor(state, null), ai, web: state.web, folder: state.folder, work: Boolean(state.folder), way: state.way, beforePlan: state.beforePlan, without: false, notice: "", settings: state.settings, tune: { ...has, ...state.tune },
    servers: task.mcp?.map(({ id }) => id) ?? [], chats: state.chats.filter(({ taskId }) => taskId !== task.taskId) });
  const went = await ask(api, you, files);
  // When this fails the chat stands in the list again after a reload. Nothing is lost, so nobody has to hear about it.
  if (went) void pinAlong(api, task.taskId, api.state.open).then(() => archive(task)).catch(() => undefined);
  return went;
}

export const admissionActs = {
  async reconcile(_, __, api) {
    const sent = api.state.sent;
    const task = await reconcile(api);
    if (task && stillHere(api, sent)) await arrived(api, sent, task);
  },
  async "retry-original"(_, __, api) {
    const { pending, sent, retryReady, checking } = api.state;
    if (!pending || !sent || checking || !retryReady) return;
    api.draw({ checking: true, retryReady: false });
    try {
      const task = await admit(api, sent, pending, true);
      if (task && stillHere(api, sent)) await arrived(api, sent, task);
    } catch (error) {
      if (error?.code !== PAUSED) throw error;
      api.set({ pending: null, checking: false, notice: "" });
      await onceMore(api, sent, sent.ai); // it went out by itself and never arrived. Now the person has pressed for it
    } finally {
      if (api.state.pending === pending) api.draw({ checking: false });
    }
  }
};
