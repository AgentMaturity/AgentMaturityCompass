// The same question to a second AI, or once more to the same AI with more thinking: two answers side by side, and the
// person takes one. The second answer comes in a chat of
// its own, so the open chat stays as it is until then. The chat of the answer that was not taken ends and leaves the list.
// talk.js draws the two.
import { html } from "../look/html.js";
import { btn, line } from "../look/kit.js";
import { grow } from "../look/words.js";
import { companyOf, known, nameOf, onThisComputer, remember } from "./ais.js";
import { newNumber, pack, question, refuse, withModel } from "./ask.js";
import { moveWords } from "./bar.js";
import { connect } from "./connect.js";
import { endedBadly, kindOf, whatHappened } from "./fails.js";
import { now, openChat } from "./flow.js";
import { nameOfChat } from "./list.js";
import { follow, pour, tail, writing } from "./live.js";
import { pinAlong } from "./marks.js";
import { anotherAi, choices, leavesNow, menu } from "./menus.js";
import { archive, deliver } from "./send.js";
import { canMove, read, rename, tookAnswer } from "./server.js";
import { carried, harder } from "./tune.js";
import { costOf, turnsOf, wordsOnly } from "./turns.js";
import { moveList } from "./waiting.js";

/** A second AI needs the chat up to the question. Where AMC cannot copy it, only a first question can go to both. */
export const canAskBoth = ({ task, turns, canCopyChat }) => task.tools === "none" && !task.setup
  && (turns.length === 1 || (canCopyChat !== false && canMove(task) && turns.at(-1).n !== null && wordsOnly(turns.slice(0, -1))));

let following = null;
const poured = pour((text, more) => {
  const place = document.getElementById("c-other");
  if (!place) return;
  grow(place, text, true);
  tail(place, more);
});
/** Called after every drawing: the words of the second answer stand there again. */
function waiting(yes) {
  const note = document.getElementById("c-other-complete");
  if (note) note.hidden = !yes;
}
export const twoAgain = ({ two }) => {
  if (two?.busy) { poured.again(); waiting(following?.waiting); }
  else if (following) stop();
};

export function stop() {
  following?.stop();
  following = null;
  poured.stop();
}

/* ---- the second question ---- */

let more = null; // the next higher level of the AI of this chat (tune.js), or null
async function other(_, button, api) {
  const { open } = api.state, found = await harder(api.state).catch(() => null); // without it the other AIs can still answer
  if (api.state.open !== open || !api.state.chat) return;
  more = found;
  menu(api, button, "Who else should answer?", html`${more && line("retry", "The same AI, thinking harder", { act: "harder", text: `${more.level} instead of ${more.before}` })}${
    choices(api.state, { without: known(api.state.chat.task), pick: chosen })}<hr>${anotherAi("ways-both")}`);
}

let wanted = null, level = null;
/** The same AI once more. It has the chat already, so only the cost is new. */
function askHarder(api) {
  if (!more) return undefined;
  [wanted, level] = [known(api.state.chat.task), more];
  return api.ask(`Ask ${nameOf(wanted)} again, thinking harder`, `This asks a second time and ${
    onThisComputer(wanted) ? "takes as long again, or longer" : "costs about as much again, or more"}.`,
  html`${btn(`Ask with “${level.level}”`, { act: "both-yes" })}${btn("Not now", { act: "amc-shut", quiet: true })}`);
}

function chosen(api, ai) {
  [wanted, level] = [remember(ai, false), null];
  const view = now(api.state), so = leavesNow(view, ai), company = companyOf(ai);
  if (!so) return askBoth(api);
  const [title, text] = view.turns.length === 1
    ? [`Your question goes to ${company}`, `${company} gets your question, and not the answer of ${nameOf(known(view.task))}.`]
    : [`The whole chat goes to ${company}`, `To answer your last question, ${company} gets every word before it too.`];
  return api.ask(title, `${so} ${text}`,
    html`${btn(`Ask ${nameOf(ai)} too`, { act: "both-yes" })}${btn("Not now", { act: "amc-shut", quiet: true })}`);
}

const NO_FILE = "AMC does not have the file of this question any more. Add it again, and ask the other AI in a new question.";

/** The pair stands in the page at once, with the second paper still empty. */
async function askBoth(api) {
  const { task, turns } = now(api.state), { text, files, lost } = question(api), id = newNumber();
  const { body, no } = lost ? { no: NO_FILE } : pack(api.state, text, files, wanted);
  api.shut();
  if (no) return refuse(api, no);
  stop();
  const more = level, ours = () => api.state.two?.id === id;
  const change = (patch) => { if (ours()) api.draw({ two: { ...api.state.two, ...patch } }); };
  api.draw({ two: { id, ai: wanted, ...(more && { levels: [more.before, more.level] }), task: null, say: "", busy: true, fail: "" }, fresh: false, ask: null });
  api.say(`${nameOf(wanted)} is writing.`);
  try {
    const ai = await withModel(wanted, api.state.can), upTo = turns.at(-1).n - 1;
    // A copy takes its choices along (nativeTaskSettings.ts). A first question starts a new chat, so they go with it.
    const tune = more ? more.tune : turns.length === 1 ? await carried(task, ai) : undefined;
    const other = await deliver({ id: newNumber(), copy: newNumber(), upTo, beside: true, again: true, words: body, ai, tune }, turns.length === 1 ? null : task);
    change({ ai, task: other });
    if (ours()) await watch(api, other, change, ours);
  } catch (error) {
    change({ busy: false, fail: whatHappened(kindOf(error, wanted), wanted) });
  }
  return undefined;
}

async function watch(api, task, change, ours) {
  const ended = (chat) => {
    const { task: other } = chat, last = turnsOf(chat.events, other).at(-1), ai = known(other), say = last?.say ?? "";
    // Nobody can press Stop for a second answer. So one that was cancelled was cut off when AMC stopped.
    const bad = endedBadly(other, last) ?? (other.turnEndReason === "cancelled" ? "restarted" : say ? null : "unknown");
    const fail = bad ? whatHappened(bad, ai) : "";
    stop();
    change({ busy: false, task: other, say: fail ? "" : say, cost: last && costOf(last, other, 1), fail });
    api.say(fail ? `${nameOf(ai)} gave no answer.` : `${nameOf(ai)} answered.`);
  };
  if (!writing(task)) return ended(await read(task.taskId)); // it ended before AMC could say that it begins
  following = follow(task.taskId, {
    words: (text) => poured.to(text), held: () => undefined, lost: () => undefined,
    mismatch: () => api.toast("AMC could not match the live words to the record. Check the finished answer.", { stay: true }),
    waiting: yes => { following.waiting = yes; waiting(yes); },
    seen: chat => {
      if (!ours()) return stop();
      if (chat.task.revision > task.revision) {
        stop();
        change({ busy: false, task: null, fail: "The other chat changed. Open it in your chat list." });
      } else if (!writing(chat.task)) ended(chat);
    }
  }, task.revision);
  return undefined;
}

/* ---- the person takes one ---- */

/** The other chat ends. When that fails it stands in the list again after a reload, and nothing is lost. */
const letGo = (task) => { if (task) void archive(task).catch(() => undefined); };

async function takeOne(which, _, api) {
  const { two, chat, names, chats } = api.state, first = which === "first";
  const won = nameOf(first ? known(chat.task) : two.ai), lost = first ? two.task : chat.task;
  const level = two.levels?.[first ? 0 : 1];
  const next = two.fail ? "" : level ? `You took the answer with “${level}”. This chat goes on with it.` : `You took ${won}'s answer. ${won} goes on from here.`;
  const others = chats.filter(({ taskId }) => taskId !== lost?.taskId);
  stop();
  if (first) api.draw({ two: null, next, chats: others });
  else {
    api.set({ chats: others, names: { ...names, [two.task.taskId]: nameOfChat(chat.task, names) } });
    // AMC names the second chat after its first words. A name that the person gave to this chat goes along.
    if (canMove(two.task) && two.task.title !== chat.task.title) await rename(two.task, chat.task.title).catch(() => undefined);
    await pinAlong(api, chat.task.taskId, two.task.taskId);
    moveList(chat.task.taskId, two.task.taskId);
    await openChat(api, two.task.taskId, "replaceState", false, true);
    const here = api.state.open === two.task.taskId, task = here ? api.state.chat.task : two.task;
    if (!here) moveWords(chat.task.taskId, task.taskId); // the person opened another chat meanwhile, and the old one ends
    api.draw({ ...(here && { next }), chats: [task, ...others.filter(({ taskId }) => taskId !== task.taskId)] });
  }
  // AMC counts only a choice between two whole answers, and counts it before the other chat ends.
  if (!two.busy && !two.fail && two.task) await tookAnswer((first ? chat.task : two.task).taskId, lost.taskId).catch(() => undefined);
  letGo(lost);
}

export const acts = {
  other, harder: (_, __, api) => askHarder(api), "both-yes": (_, __, api) => askBoth(api), "take-one": takeOne, "ways-both": (_, __, api) => connect(api, { then: chosen })
};
