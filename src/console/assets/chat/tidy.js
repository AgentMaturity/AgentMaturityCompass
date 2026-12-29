// Tidy many chats: tick them, read how many there are, then put them away, close them for good, or delete their words.
import { html } from "../look/html.js";
import { ico } from "../look/icons.js";
import { btn } from "../look/kit.js";
import { NO_MARKS, stays } from "./answers.js";
import { openChat } from "./flow.js";
import { nameOfChat } from "./list.js";
import { writing } from "./live.js";
import { drawList, isAway, isPinned, keep, listAgain, nextOpen, shown, shownAgain } from "./marks.js";
import { unread } from "./news.js";
import { waitingLine } from "./requests.js";
import { archive } from "./send.js";
import { askDeletion, canForget, deleteWords } from "./server.js";

const DAY = 86_400_000, OLD = 30, AT_ONCE = 200; // days, and the marks that AMC changes in one request
const ROOM = 20; // chats that are ticked for a person who has no room for another one
const count = (number) => (number === 1 ? "1 chat" : `${number} chats`);
const NAMED = 8; // as many names as a question holds without a long way to its buttons
/** Which chats a press reaches, by their names. */
const names = (chats, state) => html`${chats.slice(0, NAMED).map((task) => html`<span class="c-kept"><strong data-named>${nameOfChat(task, state.names)}</strong></span>`)}${chats.length > NAMED && html`<span class="c-kept">and ${count(chats.length - NAMED)} more</span>`}`;

/** The chats that can get a tick: those of the list, or the ones under "Put away". */
export const tidyable = (state) => (state.archived ? state.chats.filter((task) => !task.continuedBy && (task.archived || isAway(task, state))) : shown(state));
const ticked = (state) => tidyable(state).filter(({ taskId }) => state.tidy?.picked.includes(taskId));

const does = (state) => html`<div class="actions">${!state.archived && btn("Put away", { act: "tidy-do", val: "away", icon: "folder" })}${
  btn("Close for good", { act: "tidy-do", val: "archive", icon: "close" })}${
  canForget(state.sorted) && btn("Delete the words", { act: "tidy-do", val: "forget", icon: "close" })}</div>`;
const foot = (state) => { const number = ticked(state).length; return html`<p role="status"><strong>${number === 0 ? "Tick chats to tidy them" : count(number)}</strong></p>${number > 0 && does(state)}`; };

/** The list with a tick on every row. `about` gives the two lines of a chat (list.js). */
export const tidyList = (state, about) => html`<button type="button" class="c-act" data-act="tidy" data-val="off">${ico("back", 20)}<span>Done tidying</span></button>
  <div class="c-days"><button type="button" class="c-act" data-act="tidy-old">${ico("check", 20)}<span>Tick what is older than ${OLD} days</span></button>
  <ul>${tidyable(state).map((task) => html`<li><label class="c-open c-tick"><input type="checkbox" data-tick value="${task.taskId}"${
    state.tidy.picked.includes(task.taskId) && html` checked`}><span>${about(task)}</span></label></li>`)}</ul>
  <p class="c-none" data-no-hit hidden>No chat has these words in its name.</p></div><div class="c-ticked" data-ticked>${foot(state)}</div>`;

/** A tick changes the line at the bottom, and not the list under the finger. */
export function onTick(target, api, fill) {
  if (!target.matches("[data-tick]") || !api.state.tidy) return;
  const others = api.state.tidy.picked.filter((id) => id !== target.value);
  api.set({ tidy: { picked: target.checked ? [...others, target.value] : others } });
  for (const place of document.querySelectorAll("[data-ticked]")) fill(place, foot(api.state));
}

const LEFT = {
  waits: (n) => (n === 1 ? "1 chat is left out, because it is writing or waits for you." : `${n} chats are left out, because they are writing or wait for you.`),
  work: (n) => (n === 1 ? "1 chat used a folder or the web. Its words stay in the record." : `${n} chats used a folder or the web. Their words stay in the record.`),
  elsewhere: (n) => (n === 1 ? "1 chat belongs to the terminal or to a helper. It stays as it is." : `${n} chats belong to the terminal or to a helper. They stay as they are.`),
  done: (n) => (n === 1 ? "1 chat is closed already." : `${n} chats are closed already.`)
};
/** Why a chat is left out, or undefined when it goes along. */
function leftOut(way, task) {
  if (writing(task) || waitingLine(task)) return "waits";
  if (way === "away") return undefined;
  if (task.terminal || task.helperId || task.trial) return "elsewhere";
  if (way === "archive") return task.archived ? "done" : undefined;
  return task.tools === "none" ? undefined : "work";
}
function sorted(way, state) {
  const all = ticked(state).map((task) => ({ task, why: leftOut(way, task) }));
  const left = Object.entries(LEFT).flatMap(([why, words]) => { const { length } = all.filter((one) => one.why === why); return length > 0 ? [words(length)] : []; });
  return { go: all.filter(({ why }) => !why).map(({ task }) => task), left: left.join(" ") };
}

const WAYS = {
  archive: { title: (n) => `Close ${count(n)} for good?`, text: (n) => (n === 1 ? "Nobody can write in it again. You can still read it under “Put away”." : "Nobody can write in them again. You can still read them under “Put away”."), button: (n) => `Close ${count(n)}`, done: "closed", all: (n) => `${count(n)} ${n === 1 ? "is" : "are"} closed for good.` },
  forget: { title: (n) => `Delete the words of ${count(n)}?`, text: () => "This cannot be undone. AMC keeps a signed note of each, without the words. A copy of a chat holds the same words: tick it too.", button: (n) => `Delete ${count(n)}`, done: "deleted", all: (n) => `The words of ${count(n)} are deleted.` }
};

/** Marks for many chats, as many together as AMC takes. */
async function keepAll(api, changes) {
  for (let at = 0; at < changes.length; at += AT_ONCE) if (!(await keep(api, Object.fromEntries(changes.slice(at, at + AT_ONCE))))) return false;
  return true;
}

async function choose(way, _, api) {
  const { go, left } = sorted(way, api.state);
  if (go.length === 0) return api.ask("None of these chats can go", left);
  if (way !== "away") {
    const { title, text, button } = WAYS[way];
    return api.ask(title(go.length), html`${[text(go.length), left].filter(Boolean).join(" ")}${names(go, api.state)}`, html`${btn(go.length === 1 ? "Keep it" : "Keep them", { act: "amc-shut" })}${btn(button(go.length), { act: "tidy-yes", val: way, cls: "stop" })}`);
  }
  if (!(await keepAll(api, go.map((task) => [task.taskId, { away: task.revision }])))) return undefined;
  drawList(api, { tidy: null });
  if (go.some(({ taskId }) => taskId === api.state.open)) await openChat(api, nextOpen(api.state), "replaceState");
  return api.toast([`Put away: ${count(go.length)}.`, left].filter(Boolean).join(" "));
}

/** Where the words of a deleted chat still stand, because one chat was copied from the other and was not deleted with it. */
function stillSaid({ copies = [], unlisted = false } = {}, gone) {
  const names = copies.filter(({ number }) => !gone.some(({ taskId }) => taskId === number)).map(({ name }) => html`“<span data-named>${name}</span>”`);
  if (unlisted) names.push("a copy that you cannot tick here, for example a chat of the terminal");
  return names.length > 0 ? html`The same words can still stand in ${names.map((name, at) => html`${at > 0 && ", "}${name}`)}.` : "";
}

/** One after the other. One that AMC keeps does not stop the others, and the person can stop in between: closing the box stops it too. */
async function yes(way, _, api) {
  const { go } = sorted(way, api.state), words = WAYS[way], run = { on: true }, gone = [], kept = [], same = new Map();
  const told = () => `${gone.length} of ${go.length} ${words.done}`;
  const place = () => document.querySelector("dialog[open] #c-tidying");
  api.set({ tidying: run });
  api.ask(words.button(go.length), html`<span id="c-tidying" role="status">${told()}</span>`, btn("Stop", { act: "tidy-stop" }));
  for (const task of go) {
    if (!run.on || !place() || api.state.signedOut) break;
    let closed = task.archived;
    try {
      // AMC says first whether it can delete, so that a chat which it has to keep is not closed for that.
      if (way === "forget") same.set(task, await askDeletion(task.taskId));
      if (!closed) await archive(task, task);
      closed = true;
      if (way === "forget") await deleteWords(task.taskId);
      gone.push(task);
    } catch (error) { kept.push({ task, closed: closed && !task.archived, why: stays(error) }); }
    if (place()) place().textContent = told();
  }
  if (api.state.signedOut) return;
  const ended = [...gone, ...kept.filter(({ closed }) => closed).map(({ task }) => task)].map(({ taskId }) => taskId), { marks } = api.state.sorted;
  await keepAll(api, ended.filter((id) => marks[id]).map((id) => [id, { ...NO_MARKS, ...(way === "forget" && { project: null }) }]));
  const more = kept.filter(({ closed }) => closed).length + (way === "archive" ? gone.length : -gone.filter(({ archived }) => archived).length);
  await listAgain(api, { tidy: null, sorted: { ...api.state.sorted, closed: api.state.sorted.closed + more } });
  if (ended.includes(api.state.open)) await openChat(api, nextOpen(api.state), "replaceState");
  const rest = go.length - gone.length - kept.length, copies = gone.map((task) => ({ task, left: stillSaid(same.get(task), gone) })).filter(({ left }) => left);
  api.ask(gone.length > 0 ? words.all(gone.length) : `Nothing was ${words.done}.`, html`${rest > 0 && `You stopped. ${count(rest)} stayed as before. `}${
    kept.map(({ task, closed, why }) => html`<span class="c-kept"><strong data-named>${task.title}</strong>${closed && "It is closed for good. "}${why}</span>`)}${
    copies.map(({ task, left }) => html`<span class="c-kept"><strong data-named>${task.title}</strong>${left}</span>`)}`);
}

export const tidyActs = {
  tidy(on, _, api) {
    drawList(api, { tidy: on === "off" ? null : { picked: [] } });
    // The pressed button is gone, and the one that takes its place leads back. The keyboard stays there.
    document.querySelector(":is(dialog[open], .c-list) [data-act=tidy]")?.focus({ preventScroll: true });
  },
  /** Only what the person sees: words in the search field hide the others. */
  "tidy-old"(_, button, api) {
    const hidden = new Set([...button.closest(".c-days").querySelectorAll("li[hidden] [data-tick]")].map(({ value }) => value));
    drawList(api, { tidy: { picked: tidyable(api.state).filter((task) => !hidden.has(task.taskId) && task.updatedAt < Date.now() - OLD * DAY
      && !isPinned(task, api.state.sorted)).map(({ taskId }) => taskId) } });
  },
  "tidy-do": choose,
  "tidy-yes": yes,
  "tidy-stop"(_, button, api) { api.state.tidying.on = false; button.disabled = true; },
  /** "Mark all as read", beside the number of new answers. The list shows it at once, and the pressed button is gone then: the
   *  keyboard goes on at the first chat. */
  async "all-read"(_, __, api) {
    const { me, state } = api, kept = keepAll(api, unread(state).map(({ taskId }) => [taskId, { seen: null }]));
    (document.querySelector("dialog[open] .c-open") ?? document.querySelector(".c-list .c-open"))?.focus({ preventScroll: true });
    if (!(await kept) || api.state.signedOut || api.me !== me) return;
    if (api.state.unread === state.unread) api.set({ unread: null });
    api.say("All answers count as read.");
  },
  /** No room for another chat: the oldest that were put away have a tick, else the oldest of the list. */
  async "make-room"(_, __, api) {
    const open = api.state.chats.filter((task) => !task.archived && !leftOut("archive", task)), away = open.filter((task) => isAway(task, api.state));
    const from = away.length > 0 ? away : open.filter((task) => shown(api.state).includes(task));
    const picked = [...from].sort((one, two) => one.updatedAt - two.updatedAt).slice(0, ROOM).map(({ taskId }) => taskId);
    await listAgain(api, { archived: away.length > 0 });
    shownAgain(api, { tidy: { picked } }, `${count(picked.length)} ticked`);
  }
};
