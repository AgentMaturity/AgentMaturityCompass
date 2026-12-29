// What the page knows about its chat, and how an answer comes back. The frame holds the state of the page (api.state), and
// `now` makes of it what the parts draw. ask.js sends the questions.
import { btn } from "../look/kit.js";
import { givenName, note, unnote } from "../look/noted.js";
import { shallAsk } from "../look/notices.js";
import { grow } from "../look/words.js";
import { hush, listen } from "./aloud.js";
import { available, COMPANIES, inMenu, mine, PLAN, forNew, known, madeUp, modelOf, nameOf, offerOf, onThisComputer, ordered, PDF, same, stays, takeNext, usable } from "./ais.js";
import { bringWords, draft, field, keepDraft, wordsAlong, write } from "./bar.js";
import { endedBadly, serverWords } from "./fails.js";
import { keptChoices, staying } from "./kept.js";
import { follow, pour, tail, writing } from "./live.js";
import { tellOnce } from "./near.js";
import { programProblem } from "./programView.js";
import { allChats, rawId, read, recordedAt, rows, unreadHelpers, used } from "./server.js";
import { onlyPrograms, programsOf } from "./servers.js";
import { keepsAboutYou } from "../self/facts.js";
import { chatNotice, onWeb, searchRules, usualWeb, webFor, withWork } from "./setup.js";
import { startWith } from "./start.js";
import { chatLocation } from "./taskAddress.js";
import { isPrivate } from "./private.js";
import { along } from "./reading.js";
import { unreadBack } from "./steer.js";
import { alive, endsAt, joined, lastReadFolder, over, turnsOf } from "./turns.js";
import { addTerminal, tellFull } from "./whole.js";

export { available, inMenu, usable }; // where the pages of a chat look for them

/* ---- the state, and what is drawn of it ---- */

const asked = ({ text, files, ai: { provider, model, helperId } }) => ({
  you: text, files: files.filter(({ type }) => !type).map(({ name }) => name),
  pictures: files.filter(({ type }) => type).map(({ bytes, type, mimeType, own }) => ({ byteLength: bytes, type, mimeType, own })), say: "", steps: [], provider, model, helperId
});

/** The state of the page as the parts draw it: the turns of the open chat, and whether somebody writes in it. */
export function now(state) {
  const { open, chat, sent, times, ends = [], fail } = state, task = chat?.task ?? null, mine = sent?.open === open;
  const all = (chat ? turnsOf(chat.events, task) : []).map((turn, index) => ({ ...turn, ...ends[index], at: turn.at ?? times[index] ?? null }));
  // Another AI answers the last question once more: until AMC has the copy of the chat, the old try does not count.
  const told = mine && !sent.there ? all.slice(0, sent.before) : all;
  const waits = Boolean(mine && told.length <= sent.before), busy = (waits && !fail && !state.pending) || writing(task);
  const writer = waits ? sent.ai : task ? known(task) : state.ai;
  // A question that was asked again, because it got no answer, stands there once.
  const turns = [...told, ...(waits ? [asked(sent)] : [])]
    .filter((turn, index, every) => turn.helperId || turn.say || turn.steps.length > 0 || every[index + 1]?.you !== turn.you)
    .map((turn, index, every) => (busy && index === every.length - 1 && !turn.provider
      ? { ...turn, provider: writer.provider, model: writer.model } : turn));
  const last = turns.at(-1);
  const checkNext = state.canCopyChat !== false && fail && !fail.checked && !sent && !state.stale && !state.readOnly && task?.failure && !task.continuedBy
    && !task.helperId && last?.n && last.you && !last.pictures.length && !last.files.length;
  return {
    ...state, task, turns, waits, busy, writer, checkNext, setup: task ? task.setup && { name: task.setup } : mine ? sent.setup : state.setup,
    // A copy could get another AI or other settings, and then the name of the set-up would no longer be true.
    canCopyChat: task?.setup ? false : state.canCopyChat, fail: checkNext ? { ...fail, other: undefined } : fail,
    notice: chatNotice(state),
    stopping: Boolean(state.stopping || (waits && sent.stop)) || task?.state === "cancel-requested",
    web: Boolean(state.web), // in a chat that runs: what counts from the next message on (web.js)
    folder: task ? task.tools === "workspace" && !onWeb(task) && !onlyPrograms(task) : state.folder,
    folderCopy: task ? task.folderCopy : state.folder ? state.settings?.folderCopy : undefined, // the copy of the folder that the chat works in (copyFolder.js)
    search: task ? onWeb(task) && task.tools === "workspace" : searchRules(state.can, state.ai, state.web),
    mcp: programsOf(state, task)
  };
}

/** The AI that the finished Setup of this agent names. A person without an account gets no list of agents, so for them there is none. */
export const setupAi = ({ can, agent, agents }) => {
  const ai = agents?.find(({ agentId }) => agentId === agent)?.setupAi;
  return ai && !can.demo ? forNew(can, known(ai)) : undefined;
};
/** The newest chat that this person began here. A copy can have got another AI meanwhile, and that choice counts for the copy alone. */
export const lastBegun = ({ chats, agent }) => chats?.find((task) => !task.forkedFrom && !task.queue && !task.trial && (task.agentId ?? agent) === agent);
/** The AI that a new chat takes by itself: the one that the Setup of its agent names, the person's usual one, then the one that this
 *  browser chose last for a new chat, the AI of the newest chat, and a configured one. Made-up answers are always a choice. */
export function aiFor(can, newest, setup) {
  if (can.demo) return known({ provider: "stub" }); // the example has no other AI, so nobody has to choose
  if (setup && available(can, setup)) return setup;
  const company = can.providers.find(({ id, credential, refused }) => !refused && credential?.configured && Object.hasOwn(COMPANIES, id));
  const ready = company?.id ?? can.providers.find(p => p.id === PLAN && !p.refused)?.id;
  return mine(can)[0] ?? usable(can)[0]
    ?? (newest && !newest.helperId && !madeUp(newest) && available(can, newest) ? forNew(can, known(newest)) : null) ?? (ready ? known({ provider: ready }) : null);
}

/** Why a new chat does not begin with the AI of its agent (`setup`, under the name of the agent) or with the usual AI of this person, or "". */
export function whyNot(can, ai, setup, agent) {
  if (can.start?.damaged && !setup) return `AMC cannot read what you saved about yourself, so ${ai ? `${nameOf(ai)} answers` : "choose an AI"}.`;
  const usual = setup ?? forNew(can, ordered(can)[0]);
  if (!usual || available(can, usual)) return "";
  const offer = offerOf(can, usual), reason = offer?.refused ? "The rules here do not allow it"
    : offer?.credential?.configured === false ? "AMC has no key for it now" : "It is not available here now";
  const name = ai && nameOf(ai) === nameOf(usual) ? modelOf : nameOf; // two AIs of one company
  return `${name(usual)} is ${setup ? `the AI of ${agent}` : "your usual AI"}. ${reason}, so ${ai ? `${name(ai)} answers` : "choose another one"}.`;
}

/** Which AI answers for this agent and why, when a chat without the agent would begin with another one. */
export function whySetup(can, ai, setup, agent, newest) {
  if (!setup || !ai || !same(ai, setup)) return "";
  const other = aiFor(can, newest), name = other && nameOf(ai) === nameOf(other) ? modelOf : nameOf;
  return other && same(ai, other) ? "" : `${name(ai)} answers here, because the Setup of ${agent} names it.${
    other && (!onThisComputer(ai) || ai.leaves) && stays(other) ? ` With ${name(other)} your words would stay here.` : ""}`; // only what AMC knows of both
}

/** Puts a chat into the list. `old`: the chat that it takes the place of. */
export const put = (all, task, old) => [task, ...all.filter(({ taskId }) => taskId !== task.taskId && taskId !== old)]
  .filter(alive).sort((one, two) => two.updatedAt - one.updatedAt);

export const failOf = ({ can, chat, agent }, kind, ai, more) => ({
  kind, ai, agent: chat?.task.agentId ?? agent, stop: chat?.task.stop, owner: can.owner, through: can.proxy?.through, other: usable(can).find((one) => one.provider !== ai.provider && one.provider !== forNew(can, ai).provider && !madeUp(one)), ...more
});

/** When AMC restarts, an answer counts as cancelled, and AMC does not say by whom. This page knows: its stream broke, and the
 *  person did not press Stop here. */
const cutOff = ({ halted }, task) => task.turnEndReason === "cancelled" && !task.stop && following?.id === task.taskId && following.broke
  && halted !== task.lastClientRequestId;

/** How the last answer of a chat ended badly, as the card needs it, or null. */
function badEnd(state, { task, events }, ai) {
  if (task.helperId) return null;
  const turns = turnsOf(events, task), turn = turns.at(-1), kind = endedBadly(task, turn) ?? (cutOff(state, task) ? "restarted" : null);
  return kind && failOf({ ...state, chat: { task } }, kind, ai, {
    why: ["locked", "proxy", "programs"].includes(kind) ? serverWords(task).plain : undefined, programs: Boolean(task.mcp), text: kind.startsWith("hook") ? state.sent?.text : turn?.you, returnsAt: task.failure?.returnsAt, pictures: turn?.pictures.length > 0, pdf: turn?.pictures.some(({ mimeType }) => mimeType === PDF), closed: task.state === "closed", longer: turns.length > 1
  });
}

/** The card under the last answer of a chat, or null. When the page knows already how that answer ended, nothing that the program does later
 *  changes it: the same card stays, with all that the person began with it, until the chat goes on or takes no more words. */
export function failFor(state, chat) {
  if (!chat || chat.task.trial || chat.task.queue || writing(chat.task)) return null;
  const { task } = chat, was = state.chat?.task;
  if (state.sent || !was || writing(was) || was.taskId !== task.taskId || was.revision !== task.revision || was.turnEndReason !== task.turnEndReason)
    return badEnd(state, chat, known(task));
  return over(task) && !over(was) ? null : state.fail;
}

const RULES_CHANGED = "The rules of the folder changed. Choose the folder again.";
const RULES_COUNT = "The rules of the folder changed since you chose it. Your chat begins with the new ones.";
/** What this window kept for a new chat, as far as it still counts, under an AI that the person just chose on another page.
 *  Work after leaving is never brought back. The folder, or the copy of it, stays the place also when its rules changed meanwhile,
 *  and tools that the person took away stay away. */
function begun(state, setup) {
  // A set-up on the page can have stricter choices even when this window cannot save them.
  const { can } = state, kept = can.demo ? {} : setup ? state : keptChoices();
  const ai = [!can.demo && forNew(can, takeNext()), kept.ai].find((one) => one && available(can, one)) ?? aiFor(can, lastBegun(state), setupAi(state)), own = !kept.ai || ai && same(ai, kept.ai);
  const left = kept.settings?.toolNames?.filter((name) => can.scope?.chatTools?.includes(name) && (!setup?.toolNames || setup.toolNames.includes(name))), none = left?.length === 0;
  const first = startWith({ can }, ai), old = none || Boolean(kept.folder) && kept.folder !== can.scope?.digest;
  const without = kept.plain || kept.web || old || isPrivate({ tune: kept.tune }); // what the person chose here, before the usual start
  const chosen = kept.folder && !none && can.scope?.ready && offerOf(can, ai)?.tools !== false ? can.scope.digest : null, folder = chosen ?? (without ? null : first.folder);
  const web = kept.web === undefined ? usualWeb(can, ai) : webFor(can, ai, kept.web);
  const { validation, detached, ...settings } = staying(kept.settings, folder);
  return {
    ai, folder, way: !kept.way ? first.way : can.scope?.ways?.includes(kept.way) || kept.way === "small" && can.scope?.smallChanges ? kept.way : undefined, beforePlan: kept.beforePlan, without: !without && first.without, work: Boolean(folder), web: !folder && web,
    settings: { ...settings, ...(settings.toolNames && { toolNames: left }), ...(validation && validation.configSha256 === can.validation?.configSha256 && { validation }) },
    servers: Array.isArray(kept.servers) ? kept.servers : null,
    tune: own ? kept.tune ?? {} : {}, notice: old ? chosen ? RULES_COUNT : RULES_CHANGED : without ? "" : first.notice
  };
}

/** The state for one chat, or for a new one. */
export function stateFor(state, chat, setup = null) {
  const start = chat ? null : begun(state, setup), ai = chat ? known(chat.task) : start.ai, open = chat?.task.taskId ?? "new";
  return {
    open, chat, ai, offered: null, wishId: null, steering: false, steered: [], changing: false, stale: false, pending: null, reviews: null,
    observed: Date.now(), settings: {}, tune: {}, servers: null, work: withWork(chat?.task), decisions: {}, notice: "",
    submitting: false, review: null, stopping: false, typed: draft(open), heldQuestion: null, sent: null, unread: null,
    fail: failFor(state, chat),
    times: [], ends: [], sum: null, used: [], ask: null, files: [], fresh: false, next: "", kind: "", change: null, finding: false, web: onWeb(chat?.task), folder: null, setup: null, way: chat?.task.way, beforePlan: chat?.task.wayBefore,
    without: false, declined: null, picks: null, goOn: null, goOnEnd: null, two: null, halted: null, shortLeft: null, near: null, ...start
  };
}

/* ---- opening a chat ---- */

export const address = (id, how) => history[how]({ chat: id }, "", chatLocation(rawId(id)));

export const TOO_LONG = "NATIVE_CHAT_TOO_LONG"; // what `read` says of a chat that AMC cannot open any more
let opening = 0;
let following = null; // { id, stop, look, broke }: the answer that this page follows. broke: its stream ended too early
const poured = pour((text, more) => {
  const place = document.getElementById("c-live");
  if (!place) return;
  along(() => {
    if (following?.id.startsWith("program:")) place.textContent = text;
    else grow(place, text, true);
    tail(place, more);
  });
  if (following?.turn) listen(following.turn, text, following.id.startsWith("program:"));
});

export function leave() {
  following?.stop();
  following = null;
  poured.stop();
  hush();
}
/** Reads the open chat now, and not only after the usual pause. */
export const look = () => following?.look();

/** The times of older answers, how long each took and what it cost, and what went along with the last one. They come after the words, so nobody waits. */
export async function learnMore(api) {
  const { chat } = api.state;
  if (!chat || chat.task.terminal || writing(chat.task)) return;
  const id = chat.task.taskId, turns = turnsOf(chat.events, chat.task);
  if (chat.task.helperId) {
    const times = api.state.times.slice();
    for (const [i, turn] of turns.entries()) {
      if (!turn.record || turn.at || times[i]) continue;
      if (api.state.chat !== chat || document.hidden) return;
      times[i] = await recordedAt(turn.record).catch(() => null);
    }
    if (api.state.chat === chat && times.some((time, i) => time && time !== api.state.times[i])) api.draw({ times, fresh: false });
    return;
  }
  const [{ events, cost: sum }, lines] = await Promise.all([
    rows(id).catch(() => ({ events: [] })),
    keepsAboutYou(api.me) ? used(id, chat.task.revision) : []
  ]);
  const ends = endsAt(events, turns);
  // A waiting message can have gone out meanwhile. What AMC knew then does not belong under the next question.
  if (api.state.chat === chat && api.state.open === id) api.draw({ times: ends.map((end) => end?.at ?? null), ends, sum: sum ?? null, ...(!api.state.sent && { used: lines }), fresh: false });
}

/** What the person has in hand for the next message of the open chat, as far as it is not what every chat begins with. */
function inHand(state) {
  const first = stateFor(state, state.chat, state.setup), { files, change, tune, ai, way, beforePlan, web, declined } = state;
  return { typed: field()?.value ?? first.typed, heldQuestion: state.heldQuestion, files, change, tune, declined, ...(!same(ai, first.ai) && { ai }), ...(way !== first.way && { way, beforePlan }), ...(web !== first.web && { web }) };
}

export const sameScope = (one, two) => one?.digest === two?.digest && one?.ready === two?.ready;

/** A list or a search can name folders that the next rules leave out. */
export function takeRules(api, can) {
  if (sameScope(api.state.can?.scope, can.scope)) return api.set({ can });
  // Signing a rule here can leave the current chat open with steps from the previous rules.
  const { chat } = api.state;
  const clear = chat?.events?.some(event => event.readFolder);
  api.set({ can, readFolders: null, said: null, ...(clear && {
    chat: { ...chat, events: chat.events.map(({ readFolder, ...event }) => event) }
  }) });
  void addTerminal(api);
}

/** @param {string} id of the chat, or "new"
 *  @param {boolean | { can: object, start?: object }} [again] the open chat is read again, and what the person has in hand stays.
 *    With `can` the rules changed: what AMC can do now counts from the moment when the chat is read too. `start`: what a new chat keeps on top
 *  @param {boolean} [instead] this chat takes the place of the open one, and what the person typed until now goes along */
export async function openChat(api, id, how = "pushState", again = false, instead = false) {
  if (Object.values(api.state.decisions ?? {}).some(item => item.sending)) return api.toast("Wait for AMC to confirm your answer.");
  if (api.state.pending) return api.toast("AMC does not know yet whether your question arrived. Press “Refresh status” first.");
  if (api.state.changing || api.state.steering || api.state.sent && !api.state.sent.there && !api.state.fail)
    return api.toast("One moment. AMC still takes your last step.");
  const request = ++opening, original = api.state.sent;
  let chat = null;
  try { if (id !== "new") chat = await read(id, 0, again.can ? null : api.state.chat); }
  catch (error) { if (error?.code !== TOO_LONG) throw error; return tellFull(api, id); }
  if (api.state.signedOut || request !== opening || api.state.sent && api.state.sent !== original || api.state.changing || api.state.pending) return;
  if (chat && api.state.open === id && chat.task.updatedAt < api.state.chat?.task.updatedAt) return;
  const { open, copyingRules } = api.state;
  // A draft for a reload includes the refused question. Under new rules it goes out separately, even when the field was cleared.
  const typed = instead && open !== id && (copyingRules === open ? field()?.value ?? api.state.typed ?? "" : draft(open) || field()?.value || false);
  const heldQuestion = copyingRules === open && !original?.there && original?.text;
  wordsAlong(id, api.state.chat?.task);
  if (typed !== false) {
    keepDraft(id, [heldQuestion, typed].filter(Boolean).join("\n\n"));
    keepDraft(open, "");
  }
  const hand = again && inHand(api.state);
  const folder = open !== id && !again.can && lastReadFolder(api.state, open);
  if (folder && folder !== api.state.readFolders?.[open]) api.set({ readFolders: { ...api.state.readFolders, [open]: folder } });
  if (again.can) takeRules(api, again.can);
  const start = again.start, first = stateFor(api.state, chat, start && (start.setup ?? api.state.setup));
  // The set-up supplies the AI again. The rules decide which of the person's tools and checks can stay.
  const next = { ...first, ...(typed !== false && { typed, heldQuestion }), ...hand, ...start, ...(start?.setup && {
    settings: staying(first.settings, start.folder), ...(start.folder && !first.folder && { setup: null, folder: null, work: false })
  }) };
  if (chat && new URLSearchParams(location.search).has("agent") && !chat.task.helperId && !chat.task.terminal) next.work = true;
  leave();
  if (!again) write(""); // else the frame would carry the words into the next chat
  api.draw(next);
  address(id, how);
  await learnMore(api);
}

/** A press on another chat while AMC still takes the question. The chat opens as soon as AMC has it (ask.js, `arrived`). When the
 *  question does not arrive, nothing opens: the person sees first what happened. */
export function opensAfter(api, id) {
  const { sent, fail, pending, changing, steering } = api.state;
  if (!sent || sent.there || fail || pending || changing || steering) return false;
  api.set({ wish: { after: sent.id, id } });
  api.toast(`One moment. AMC takes your question first, then ${id === "new" ? "a new chat" : "the other chat"} opens.`);
  return true;
}

/** The list again, and the open chat when another window went on with it, named it, paused it, ended its pause or put it away. */
export async function refresh(api) {
  const answering = Object.values(api.state.decisions ?? {}).some(({ sending }) => sending);
  if (api.state.stale || api.state.pending || api.state.changing || api.state.sent || answering) return;
  const before = api.state.chat, request = opening;
  const { tasks, error } = await allChats(api.me, api.state.archived);
  if (api.state.chat !== before || request !== opening) return;
  const all = [...tasks, ...(error ? api.state.chats?.filter(task => task.helperId) ?? [] : [])].filter(alive).sort((one, two) => two.updatedAt - one.updatedAt);
  if (api.state.signedOut) return;
  // The page said nothing when its first look took too long. When this one fails as well, it says so.
  if (api.state.late || !error && api.state.listNotice) api.set({ late: false, listNotice: unreadHelpers(error) });
  const { open, chat, chats } = api.state, seen = all.find(({ taskId }) => taskId === open), gone = !seen && chats?.some(({ taskId }) => taskId === open);
  if (seen && chat && (seen.title ?? null) !== (chat.task.title ?? null)) api.set({ chat: { ...chat, task: { ...chat.task, title: seen.title } } });
  if (api.state.submitting || now(api.state).busy || !seen && !gone || seen && seen.revision === chat?.task.revision && seen.state === chat.task.state && seen.pausedByPerson === chat.task.pausedByPerson) return api.draw({ chats: all });
  api.set({ chats: all });
  await openChat(api, open, "replaceState", true).catch(async (failure) => {
    if (failure?.status !== 404) throw failure;
    // The words of the chat were deleted. What the person writes now was not, unless it changes one of its messages. Words
    // for a private chat never go into another one.
    const begun = api.state.change || isPrivate({ task: chat?.task }) ? "" : field()?.value;
    await openChat(api, "new", "replaceState");
    if (api.state.open !== "new") return; // the page waits for AMC and has said so
    keepDraft(open, "");
    if (begun) bringWords(api, begun);
    api.toast("This chat was deleted in another window.", { stay: true });
  });
}

/* ---- the answer comes back ---- */

const showNote = (id, yes) => { const note = document.getElementById(id); if (note) note.hidden = !yes; };

/** Called after every drawing: the page follows the open chat as long as somebody writes in it. */
export function followOpen(api) {
  const { chat, open } = api.state;
  if (now(api.state).busy) {
    poured.again();
    if (following?.waiting) showNote("c-complete", true);
  }
  if (chat && !writing(chat.task)) unnote(open); // the person sees how it ended
  if (api.state.pending || api.state.stale || !chat || !writing(chat.task) || following?.id === open) return;
  leave();
  following = { id: open, began: Date.now(), turn: `${open}/${chat.task.revision}`, ...follow(open, {
    words: (text) => poured.to(text),
    waiting: (yes) => { following.waiting = yes; showNote("c-complete", yes); },
    held: (yes) => showNote("c-held", yes),
    have: () => api.state.open === open ? api.state.chat : null,
    seen: (next) => { showNote("c-lost", false); void seen(api, next); },
    broke: () => { following.broke = true; },
    mismatch: () => api.toast("AMC could not match the live words to the record. Check the finished answer.", { stay: true }),
    lost: (error) => {
      if (api.state.work && (error.status === 404 || error.code === "NATIVE_EVIDENCE_UNAVAILABLE")) {
        leave();
        api.draw({ stale: true, notice: "AMC could not confirm the chat. Refresh status." });
        return;
      }
      if (chat.task.helperId && error?.code) {
        if (error.status === 404 || error.code === "HISTORY_UNAVAILABLE") {
          leave();
          api.ask("Chat with Codex", programProblem(error), btn("Start a new chat", { act: "new-helper" }));
          return;
        }
        api.toast(programProblem(error), { stay: true });
      }
      if (error?.status === 404) return openChat(api, "new");
      if (error?.code === TOO_LONG) return tellFull(api, open);
      if (error?.code === "NATIVE_EVIDENCE_UNAVAILABLE") api.toast(error.message, { stay: true });
      showNote("c-lost", true);
    }
  }, chat.task.revision) };
  note(api.state.agent, open, chat.task.revision); // from now on every page of AMC tells how it ended
}

async function seen(api, next) {
  const { state } = api, before = state.chat, chat = joined(before, next);
  if (state.open !== chat.task.taskId || !before || chat.task.revision < before.task.revision
    || (chat.task.revision === before.task.revision && (chat.task.helperId
      // A helper's admission carries a local time. Only the server event order is comparable here.
      ? chat.events.length < before.events.length
      : chat.task.updatedAt < before.task.updatedAt || chat.task.nextCursor < before.task.nextCursor))) return;
  const told = turnsOf(chat.events, chat.task).length;
  const times = state.times.slice();
  if (chat.task.helperId && chat.task.state === "ready" && chat.events.at(-1)?.kind === "answer") times[told - 1] = chat.task.updatedAt;
  const patch = { chat, times, observed: Date.now(), chats: put(state.chats, chat.task), sent: state.sent && told > state.sent.before ? null : state.sent };
  if (!writing(chat.task)) return settled(api, patch);
  if (chat.task.revision > before.task.revision) {
    leave();
    return api.draw({ ...patch, stopping: false, sent: null, notice: "Another window changed this chat." });
  }
  const changed = before.events.length !== chat.events.length || before.task.state !== chat.task.state
    || JSON.stringify([before.task.approvals, before.task.plans, before.task.queue, before.task.approvalError, before.task.waiting?.again])
      !== JSON.stringify([chat.task.approvals, chat.task.plans, chat.task.queue, chat.task.approvalError, chat.task.waiting?.again]);
  if (changed) api.draw(patch); else api.set(patch);
}

/** Reads the open chat, whose answer ended before the page could follow it. */
export const catchUp = async (api) => seen(api, await read(api.state.open));

/** The answer is complete, or it ended badly. */
async function settled(api, { chat, chats: all, sent, times: reported }) {
  const { task } = chat, ai = known(task), times = [...api.state.times.slice(0, turnsOf(chat.events, task).length - 1), task.updatedAt];
  // A question that never got into the record has no answer either, and nobody says why.
  const nobodySays = !task.helperId && sent && task.turnEndReason !== "cancelled";
  const fail = task.trial || task.queue ? null : badEnd(api.state, chat, ai) ?? (nobodySays ? failOf(api.state, "unknown", ai, { text: sent.text }) : null);
  // The record does not hold this question, for example because a hook refused it. Whoever leaves the page finds its words in the field again.
  if (fail && sent && !draft(task.taskId)) keepDraft(task.taskId, sent.text);
  const began = following?.began, stoppedHere = api.state.halted && api.state.halted === task.lastClientRequestId;
  const ok = !fail && !task.stop && !["stopped", "failed"].includes(task.state) && task.turnEndReason !== "cancelled";
  leave();
  const wish = api.state.wishId && api.state.wishId === task.lastClientRequestId && !fail && task.turnEndReason === "complete";
  const offered = api.state.offered ?? (wish ? turnsOf(chat.events, task).at(-1)?.n : null);
  api.draw({ chat, chats: all, sent, offered, near: tellOnce(task), wishId: null, times: task.helperId ? reported : times, fresh: true, fail: fail && { ...fail, live: true }, stopping: false,
    telling: ok && !stoppedHere && shallAsk(began) ? task.taskId : null, ...unreadBack(api.state, chat) });
  if (!stoppedHere) tellSoon(api, task, ok);
  await learnMore(api);
}

/** For look/notices.js. */
/** Nobody waits for an answer that they stopped, that the next message has followed already, or that another AI gives now
 *  (takeOver.js). As long as AMC asks for that AI, or sends the next round of a goal, it is too early to say how it ended. */
function tellSoon(api, task, ok) {
  setTimeout(() => {
    const { open, fail, chats } = api.state, here = open === task.taskId;
    if (here && (fail?.checking || api.state.goOn?.sending)) return tellSoon(api, task, ok);
    if (here ? now(api.state).busy || fail?.goes : !ok && !chats?.some(({ taskId }) => taskId === task.taskId)) return undefined;
    return tell(task, ok);
  }, 500);
}
const tell = (task, ok) => dispatchEvent(new CustomEvent("amc-answer-ready", { detail: { id: task.taskId, revision: task.revision, ok,
  needs: Boolean(task.handed), path: `./chat${chatLocation(rawId(task.taskId))}`, name: givenName(task) } }));
