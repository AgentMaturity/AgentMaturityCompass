// What the one button under a failure does (fails.js names it). The question that got no answer goes out again: as it was,
// to another AI, in a new chat, or changed by the person.
import { deliver } from "./send.js";
import { modelsOf, nextAi } from "./server.js";
import { again, ask, askedHere, newNumber, question, refuse } from "./ask.js";
import { known, onThisComputer } from "./ais.js";
import { field, goesOnIn, keepDraft, write } from "./bar.js";
import { now, openChat, put } from "./flow.js";
import { stopWaiting, waitFor, wentOut } from "./later.js";
import { pinAlong } from "./marks.js";
import { leavesNow, plainChat, take } from "./menus.js";
import { RESTS, searchRules, setupProblem, webAccess } from "./setup.js";
import { takesOver } from "./takeOver.js";
import { keepsSettings } from "./tune.js";
import { moveList } from "./waiting.js";

/** The question begins a new chat, with the same AI. */
/** @param {{ tune?: object, servers?: string[] | null }} [more] what the new chat begins with: its choices, and its tool programs */
async function inNewChat(api, folder, { tune = {}, servers = null } = {}) {
  const { text, files, lost } = question(api), { ai, way } = api.state;
  if (!await plainChat(api, { ai, folder, work: Boolean(folder), tune, way: folder || !servers ? way : undefined, servers }, lost ? text : "")) return undefined;
  return lost ? refuse(api, "Add the file again, then send your words. AMC does not keep files for a second try.") : ask(api, text, files);
}

/** The same question without the wish for a summary, which OpenAI refused. A chat that keeps its settings cannot go on so. */
function withoutSummary(_, __, api) {
  const { task, folder } = now(api.state), tune = { ...api.state.tune, "chat.summary": "never" };
  if (task && keepsSettings(now(api.state))) return inNewChat(api, folder ? api.state.can.scope.digest : null, { tune });
  api.set({ tune });
  return again(api, api.state.ai, { changed: true });
}

/** The same question at the usual speed. A chat keeps the speed it started with, so it goes on in a copy or in a new chat. */
function slower(_, __, api) {
  const { task, folder } = now(api.state), { fast: _fast, ...tune } = api.state.tune ?? {};
  if (task && keepsSettings(now(api.state))) return inNewChat(api, folder ? api.state.can.scope.digest : null, { tune: { ...task.settings, ...tune } });
  api.set({ tune });
  return again(api, api.state.ai, { changed: true });
}

/** The words go back into the field, so that the person can change them. */
function back(_, __, api) {
  const { text, files } = question(api);
  api.draw({ sent: null, fail: null, files });
  write(text);
  keepDraft(api.state.open, text);
  field().focus();
}

/** An AI "on this computer" may run in the cloud of its maker. The program there knows. Unknown counts as the cloud. */
async function sure(ai) {
  if (ai.leaves !== null || !onThisComputer(ai)) return ai;
  const { models } = await modelsOf(ai.provider).catch(() => ({ models: [] }));
  return { ...ai, leaves: models.find(({ id }) => id === ai.model)?.leaves ?? null };
}

// A read can suggest a destination. Only a press can copy the conversation, or the ticks of the person (takeOver.js).
export async function suggest(api) {
  const { fail, chat } = api.state;
  if (!fail || fail.checked || fail.checking) return;
  const { checkNext, turns } = now(api.state);
  if (!checkNext) return;
  const task = chat.task, turn = turns.at(-1);
  const pending = { ...fail, checking: true };
  api.set({ fail: pending });
  const next = await nextAi(task.taskId).catch(() => null), ai = next?.takesOver ? await sure(known(next)) : null;
  if (api.state.fail !== pending || api.state.chat?.task.revision !== task.revision) return;
  const checked = { ...fail, checked: true };
  if (!next?.provider || !next.model || !next.name || !next.sentence) return api.draw({ fail: checked });
  const view = now(api.state), by = takesOver({ next, view, askedHere: askedHere(task), leaves: Boolean(ai && leavesNow(view, ai)) });
  api.draw({ fail: { ...checked, next, revision: task.revision, prompt: turn.you, upTo: turn.n - 1, goes: by } });
  if (by) await goNext(api, true);
}

async function goNext(api, takeOver) {
  const { fail, chat, stale, changing, readOnly, can, web: wanted } = api.state;
  if (!fail?.next || stale || changing || readOnly || chat.task.revision !== fail.revision) return;
  // The web counts as the person set it since the last answer. An AI that cannot search gets the chat without it.
  const web = Boolean(wanted) && webAccess(can, fail.next).available && !searchRules(can, fail.next, true); // that service needs a chat of its own
  const attempt = fail.attempt?.web === web ? fail.attempt : { id: newNumber(), copy: newNumber(), upTo: fail.upTo, ai: fail.next, words: { prompt: fail.prompt }, web, takeOver, way: chat.task.way };
  api.set({ changing: true, fail: { ...fail, attempt } });
  try {
    const child = await deliver(attempt, chat.task);
    moveList(chat.task.taskId, child.taskId);
    if (api.state.signedOut) return;
    void pinAlong(api, chat.task.taskId, child.taskId);
    if (api.state.open !== chat.task.taskId) return;
    api.set({ changing: false, chats: put(api.state.chats, child, chat.task.taskId) });
    const { files } = api.state;
    keepDraft(chat.task.taskId, field()?.value ?? ""); // only what stands in the field goes along: the question went with the copy
    goesOnIn(chat.task.taskId, child.taskId);
    await openChat(api, child.taskId, "replaceState", false, true);
    if (files.length > 0 && api.state.open === child.taskId) api.draw({ files });
    if (wanted && !web) api.toast("This AI cannot search here. Only this chat is selected.");
  } catch {
    if (api.state.fail?.goes) api.draw({ changing: false, fail: { ...api.state.fail, goes: false, attempt: undefined } }); // then a press can ask
    else api.toast("AMC could not confirm the answer. Try again.", { stay: true });
  } finally { api.set({ changing: false }); }
}

/** The time has come. Only for the question that the person chose: when the chat went on, or another one is open, nothing goes out.
 *  A chat that AMC let rest starts again for it. When its person paused the chat, nothing goes out, and the card stays for a press. */
async function goOn(api, { taskId, revision }) {
  const { state } = api, { chat, open, fail } = state;
  if (!api.me || open !== taskId || chat?.task.revision !== revision || !fail || state.sent || state.changing || state.stale || state.readOnly || setupProblem(state).replace(RESTS, "")) return;
  wentOut(taskId, now(state).turns.at(-1).n + 1);
  if (await again(api, known(chat.task), { byItself: true }) === false && api.state.open === taskId) api.draw({ fail });
}

export const acts = {
  wait(_, __, api) {
    if (question(api).lost) return again(api); // it says which files are missing, now and not later
    const said = waitFor(now(api.state), (at) => { void goOn(api, at).catch(() => undefined); });
    api.draw({});
    return api.say(said ?? "It is free again. Try again now.");
  },
  "no-wait"(_, __, api) {
    stopWaiting();
    api.draw({});
    api.say("AMC does not wait.");
  },
  "ask-next": (_, button, api) => button.isConnected === false ? undefined : goNext(api, false),
  again: (_, __, api) => again(api),
  back,
  "ask-other": (_, __, api) => take(api, api.state.fail.other),
  "ask-new": (_, __, api) => inNewChat(api, now(api.state).folder ? api.state.can.scope.digest : null),
  "ask-bare": withoutSummary,
  "ask-slow": slower,
  "ask-plain": (_, __, api) => inNewChat(api, null, { servers: [] })
};
