// Your chats: the column on the left, and the same list in a box when the window has no room for a column.
import { asksLine } from "./handed.js";
import { waitingLine } from "./requests.js";
import { taskStateLabel } from "../nativeTasksView.js";
import { withWork } from "./setup.js";
import { html } from "../look/html.js";
import { ico } from "../look/icons.js";
import { btn } from "../look/kit.js";
import { known, nameOf } from "./ais.js";
import { writing } from "./live.js";
import { clock, dayOf } from "./turns.js";

const LONGEST = 60; // characters, as many as AMC gives to a name
const day = (time) => new Date(time).toLocaleDateString("en-GB", { day: "numeric", month: "long" });

/** The name of a chat that nobody named: the first words that a person wrote in it. */
export function firstWords(text) {
  const line = text.replace(/\s+/g, " ").trim();
  return line.length <= LONGEST ? line : `${line.slice(0, LONGEST).replace(/\s+\S*$/, "")}…`;
}

/** AMC says so until the first question stands in the record. The page knows its words before. */
const UNNAMED = "New chat";
/** Setup gives an agent its first task in these words. In the list that is the agent's test, not a chat a person began. */
const FIRST_TASK = /^You are (.+), an agent being/;
export function nameOfChat({ title, taskId, ...ai }, names) {
  const name = (title !== UNNAMED && title) || names[taskId], test = name && FIRST_TASK.exec(name);
  return test ? `${test[1]}: its test in Setup` : name || `Chat with ${nameOf(known(ai))}`;
}

const when = (time) => (["Today", "Yesterday"].includes(dayOf(time)) ? clock(time) : day(time));

function entry(task, { names, open, chat, decisions, stale, declined }) {
  const current = task.taskId === open;
  const shown = current && chat ? chat.task : task, no = current && declined !== undefined && declined === shown.handed?.turn;
  const wait = waitingLine(shown, decisions, current && stale) || (no ? "" : asksLine(shown));
  const resting = !task.archived && !task.queue && ["idle", "released"].includes(task.state);
  const status = resting ? when(task.updatedAt) : withWork(task) || task.archived
    ? taskStateLabel(task) + " · " + when(task.updatedAt) : writing(task) ? "is writing" : when(task.updatedAt);
  return html`<li><button type="button" class="c-open" data-native-task-id="${task.taskId}"${wait && html` data-waiting`} data-act="open" data-val="${task.taskId}"${
  task.taskId === open && html` aria-current="true"`}><strong>${nameOfChat(task, names)}</strong><small>${task.helperId && "Helper · "}${nameOf(known(task))} · ${
  wait || status}</small></button></li>`;
}

const days = (chats, state) => [...new Set(chats.map(({ updatedAt }) => dayOf(updatedAt)))].map((label) =>
  html`<section><h2>${label}</h2><ul>${chats.filter(({ updatedAt }) => dayOf(updatedAt) === label)
    .map((task) => entry(task, state))}</ul></section>`);

/** `field` is the id of the search field: the column and the box can stand in the page at the same time. */
export const list = ({ chats, work, archived, listNotice = "", ...state }, field = "c-find") => html`${!state.readOnly && btn("New chat", { icon: "plus", act: "new", cls: "c-newb" })}${
  (work || archived) && html`<button class="c-act" data-act="history-list">${archived ? "Show current chats" : "Show archived chats"}</button>`}${
  listNotice && html`<p class="c-off" role="status">${listNotice}</p>`}${chats.length > 0 ? html`<label class="c-find">${ico("search", 20)}<span class="sr">Search your chats</span>
      <input type="search" id="${field}" data-find placeholder="Search your chats" autocomplete="off"></label>
    <div class="c-days">${days(chats, state)}<p class="c-none" hidden>No chat has these words in its name.</p></div>`
    : html`<p class="c-none">Your chats stand here. Nobody else sees this list.</p>`}`;

/** Hides the chats that do not have the words in their name. Returns how many are left. */
export function find(host) {
  const wanted = host.querySelector("[data-find]")?.value.trim().toLowerCase() ?? "";
  const entries = [...host.querySelectorAll(".c-days li")];
  for (const one of entries) one.hidden = !one.textContent.toLowerCase().includes(wanted);
  for (const part of host.querySelectorAll(".c-days section")) part.hidden = !part.querySelector("li:not([hidden])");
  const left = entries.filter((one) => !one.hidden).length;
  const none = host.querySelector(".c-days .c-none");
  if (none) none.hidden = left > 0;
  return left;
}
