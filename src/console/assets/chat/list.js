// Your chats: the column on the left, and the same list in a box when the window has no room for a column.
import { agentName, itsAgent, itsPage } from "./taskAddress.js";
import { day as date } from "../look/dates.js";
import { asksLine } from "./handed.js";
import { waitingLine } from "./requests.js";
import { taskStateLabel } from "../nativeTasksView.js";
import { chatsWithAgents } from "./server.js";
import { onWeb, readAgents, withWork } from "./setup.js";
import { trueWords } from "../look/cover.js";
import { html } from "../look/html.js";
import { ico } from "../look/icons.js";
import { chosen } from "../choices.js";
import { btn } from "../look/kit.js";
import { known, nameOf } from "./ais.js";
import { questionIn } from "./forThisChat.js";
import { fitSaid, saidPart } from "./finder.js";
import { planDone, writing } from "./live.js";
import { isAway, isPinned, shown } from "./marks.js";
import { dot, isNew, toNews } from "./news.js";
import { FILTERS, groupsOf, ORDERS } from "./order.js";
import { isPrivate, newPrivate } from "./private.js";
import { projectOf } from "./project.js";
import { onlyPrograms } from "./servers.js";
import { tidyable, tidyList } from "./tidy.js";
import { alive, clock, dayOf, lastReadFolder } from "./turns.js";
import { asksAgain } from "./waits.js";

const LONGEST = 60; // characters, as many as AMC gives to a name
const day = (time) => date(time, { year: false });

/** The name of a chat that nobody named: the first words that a person wrote in it. */
export function firstWords(text) {
  const own = questionIn(text), [first] = own.trim().split(/\n[ \t]*\n/, 1); // what stands below the first lines is no name, and a short greeting is none
  const line = (first.length >= 20 ? first : own).replace(/\s+/g, " ").trim();
  return line.length <= LONGEST ? line : `${line.slice(0, LONGEST).replace(/\s+\S*$/, "")}…`;
}

/** AMC says so until the first question stands in the record. The page knows its words before. */
const UNNAMED = "New chat";
/** Setup gives an agent its first task in these words. In the list that is the agent's test, not a chat a person began. */
const FIRST_TASK = /^You are (.+), an agent being/;
export function nameOfChat({ title, taskId, ...ai }, names) {
  const name = (title !== UNNAMED && title) || names[taskId], test = name && FIRST_TASK.exec(name), who = nameOf(known(ai));
  return test ? `${test[1]}: its test in Setup` : name || (who ? `Chat with ${who}` : "A chat without a question");
}

const when = (time) => (["Today", "Yesterday"].includes(dayOf(time)) ? clock(time) : day(time));

/** A chat with an agent of the person stands in the list of all chats, and it opens on the page of that agent. */
const ofAgent = (task, { agent }) => agent === "default" && !task.helperId && !task.terminal && Boolean(task.agentId) && task.agentId !== agent;
/** The names of these agents. Their ids stand there until AMC has read them. */
export function nameAgents(api) {
  const { agents, whose, agent, signedOut } = api.state;
  if (whose || agents?.length > 0 || agent !== "default" || signedOut || chatsWithAgents().length === 0) return;
  api.set({ whose: [] });
  void readAgents(api.me).then((read) => { if (read?.length > 0 && !api.state.signedOut) api.draw({ whose: read }); });
}

/** The two lines of a chat in the list: its name, and who answers in it and when. */
function about(task, state) {
  const { names, open, chat, decisions, stale, declined } = state;
  const current = task.taskId === open;
  const shown = current && chat ? chat.task : task, no = current && declined !== undefined && declined === shown.handed?.turn;
  const wait = waitingLine(shown, decisions, current && stale) || (no ? "" : asksLine(shown));
  const resting = task.archived || planDone(task) || !task.queue && ["idle", "released"].includes(task.state), plan = task.queue?.plan && writing(task);
  const time = when(task.updatedAt), status = resting ? time : withWork(task) && !plan ? taskStateLabel(task) + " · " + time : writing(task) ? asksAgain(current && chat ? chat.task : task) ? "asks again soon" : "is writing" : time;
  const who = [ofAgent(task, state) && itsAgent(task.agentId, state), task.queue?.plan && "Your plan", task.helperId && "Helper", task.terminal && "Terminal", isPrivate({ task }) && "Private", nameOf(known(task))].filter(Boolean).join(" · ");
  const folder = lastReadFolder(state, task.taskId, task.agentId);
  return { wait, lines: html`<strong data-named>${isNew(task, state) && dot}${nameOfChat(task, names)}</strong>${folder && html`<small>Read in <bdi data-named>${folder}</bdi></small>`}${status === time && !wait ? html`<small class="c-one"><span>${who}</span><span> · ${status}</span></small>` : html`<small>${who} · ${wait || status}</small>`}` };
}
function entry(task, state, more = "", below = 0) {
  const { wait, lines } = about(task, state), marks = html` class="c-open" data-native-task-id="${task.taskId}"${wait && html` data-waiting`}`;
  return html`<li${below > 0 && html` data-below="${Math.min(below, 3)}"`}>${ofAgent(task, state) ? html`<a${marks} href="${itsPage(task.agentId, task.taskId)}">${lines}</a>`
    : html`<button type="button"${marks} data-act="open" data-val="${task.taskId}"${task.taskId === state.open && html` aria-current="true"`}>${lines}</button>`}${more}</li>`;
}

const FITS = { waits: (task, { decisions }) => waitingLine(task, decisions) !== "", news: isNew, folder: (task) => task.tools === "workspace" && !onWeb(task) && !onlyPrograms(task) };
export const orderNow = () => (Object.hasOwn(ORDERS, chosen("list.order") ?? "") ? chosen("list.order") : "days");
const pin = (task, name, on) => html`<button type="button" class="c-pin" data-act="pin" data-val="${task.taskId}" aria-label="Pin ${name}" aria-pressed="${String(on)}">${ico("pin", 18)}</button>`;

/** The chats under their headings, in the order that the person chose. */
function groups(chats, state) {
  const name = (task) => nameOfChat(task, state.names), pinned = (task) => isPinned(task, state.sorted);
  return groupsOf(chats, orderNow(), { pinned, name, ai: (task) => nameOf(known(task)) || "Terminal", project: (task) => projectOf(task, state.sorted) }).map(({ title, rows }) =>
    html`<section><h2${projectOf(rows[0].task, state.sorted) === title && html` data-named`}>${title}</h2><ul>${rows.map(({ task, below }) => {
      const from = below > 0 && chats.find(({ taskId }) => taskId === task.forkedFrom);
      return entry(task, state, html`${from && html`<span class="sr">A copy of ${name(from)}</span>`}${state.sorted && pin(task, name(task), pinned(task))}`, below);
    })}</ul></section>`);
}

/** Which order and which chats the list shows. Pro has the button for it. A choice that hides chats says so in both. */
const showing = ({ only = "all" }) => html`<div class="pro"><button type="button" class="c-act" data-act="show-list">${ico("sliders", 20)}<span>Show: ${
  only === "all" ? ORDERS[orderNow()] : FILTERS[only]}</span></button></div>`;
const showAll = html`<button type="button" class="c-act" data-act="show-only" data-val="all">${ico("back", 20)}<span>Show all chats</span></button>`;

/** The chats that are not in the list: put away by the person, and closed for good. Those can only be read. */
function elsewhere({ chats, sorted, work, ...state }) {
  const away = chats.filter((task) => !task.archived && isAway(task, { sorted, open: state.open }));
  // With folder work everything that has a record can be found again: chats that go on in another one, and starts that were stopped.
  const closed = chats.filter((task) => work ? task.archived || task.continuedBy || !alive(task) || task.trial && !task.sessionId && !writing(task)
    : task.archived && !task.continuedBy);
  const part = (title, tasks, back) => tasks.length > 0 && html`<section><h2>${title}</h2><ul>${tasks.map((task) =>
    entry(task, state, back && html`<button type="button" class="c-act c-back" data-act="bring-back" data-val="${task.taskId}"
      aria-label="Bring it back: ${nameOfChat(task, state.names)}">Bring it back</button>`))}</ul></section>`;
  return html`${part("Put away", away, true)}${part("Closed for good", closed)}<p class="c-none"><a href="./old-chats">Old chats from other programs</a></p>${away.length + closed.length === 0
    && html`<p class="c-none">Nothing is put away.</p>`}`;
}

/** The way to them, at the end of the list. */
function toElsewhere({ chats, sorted, work, open }) {
  const away = chats.filter((task) => !task.archived && isAway(task, { sorted, open })).length;
  return (away > 0 || sorted?.closed > 0 || work) && html`<button type="button" class="c-act" data-act="history-list">${ico("folder", 20)}<span>Put away${away > 0 && ` · ${away}`}</span></button>`;
}

/** `field` is the id of the search field: the column and the box can stand in the page at the same time. */
export function list({ archived, listNotice = "", ...state }, field = "c-find") {
  const { only = "all" } = state, all = [...shown(state), ...archived ? [] : shown({ ...state, chats: chatsWithAgents() })], chats = only === "all" ? all : all.filter((task) => FITS[only](task, state)), notice = listNotice || state.terminalProblem || state.sorted?.problem;
  const whose = state.agent && agentName(state.agent, state.agents);
  return html`${whose && html`<p class="c-whose"><strong>${whose}</strong><a href="./chat">All other chats</a></p>`}${!state.readOnly && btn("New chat", { icon: "plus", act: "new", cls: "c-newb" })}${!archived && newPrivate(state)}${
  archived && html`<button type="button" class="c-act" data-act="history-list">${ico("back", 20)}<span>Back to your chats</span></button>`}${
  notice && html`<p class="c-off" role="status">${notice}</p>`}${archived || all.length > 0 ? html`<label class="c-find">${ico("search", 20)}<span class="sr">Search your chats</span>
      <input type="search" id="${field}" data-find placeholder="Search your chats" autocomplete="off"></label>${state.tidy ? tidyList({ ...state, archived }, (task) => about(task, state).lines) : html`${!archived && html`${showing(state)}${toNews(state)}`}${toTidy({ ...state, archived })}
    <div class="c-days">${archived ? elsewhere(state) : html`${only !== "all" && html`${chats.length === 0 && html`<p class="c-none">No chat fits this choice.</p>`}${showAll}`}${groups(chats, state)}`}<p class="c-none" data-no-hit hidden>No chat has these words in its name.</p>${saidPart(state)}${!archived && html`${toElsewhere(state)}${state.terminalNotes?.map((note) => html`<p class="c-none pro">${note}</p>`)}`}</div>`}`
    : html`${!state.terminalProblem && html`<p class="c-none">Your chats stand here. Nobody else sees this list.</p>`}${toElsewhere(state)}`}`;
}
const toTidy = (state) => !state.readOnly && state.sorted && tidyable(state).length > 1
  && html`<button type="button" class="c-act" data-act="tidy" data-val="on">${ico("list", 20)}<span>Tidy</span></button>`;
/** The list beside the chat. A person can hide it and choose its width (list.hidden, list.width). */
const some = ({ chats }) => chats.length > 0 || chatsWithAgents().length > 0;
export const column = (state) => html`<aside class="c-list" aria-label="Your chats">${list(state)}${some(state)
  && html`<button type="button" class="c-hide" data-act="hide-list" aria-label="Hide the list of your chats">${ico("back", 18)}</button>`}</aside>`;
export const columnLook = (state) => html`${chosen("list.hidden") === true && some(state) && html` data-list="hidden"`}${["narrow", "wide"].includes(chosen("list.width")) && html` data-list-width="${chosen("list.width")}"`}`;
/** The same list in a box, where the window has no room for the column. */
export const listBox = (state) => html`<div class="c-listpop">${list(state, "c-find-box")}</div>`;

/** Hides the chats that do not have the words in their name. Returns how many are left. */
export function find(host) {
  const typed = host.querySelector("[data-find]")?.value.trim() ?? "", wanted = typed.toLowerCase();
  const entries = [...host.querySelectorAll(".c-days li:not(.c-hit)")];
  for (const one of entries) one.hidden = !trueWords(one.querySelector(".c-open")).toLowerCase().includes(wanted);
  for (const part of host.querySelectorAll(".c-days section")) part.hidden = !part.querySelector("li:not([hidden])");
  const left = entries.filter((one) => !one.hidden).length;
  const none = host.querySelector("[data-no-hit]");
  if (none) none.hidden = left > 0 || !wanted;
  fitSaid(host, typed);
  return left;
}
