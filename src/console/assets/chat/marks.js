// How a person sorts their own list: which chats are put away, and which ones stand at the top. An account keeps it in AMC (src/api/chatsRouter.ts).
// Without an account on this computer the browser keeps it.
//
// A chat that was put away comes back by itself with its next message: `away` holds the number of messages it had then.
import { getCurrentUser, keepChoices } from "../api.js";
import { chosen } from "../choices.js";
import { line } from "../look/kit.js";
import { html } from "../look/html.js";
import { account } from "../self/facts.js";
import { store } from "../shell.js";
import { openChat } from "./flow.js";
import { listBox, orderNow } from "./list.js";
import { menu } from "./menus.js";
import { FILTERS, ORDERS } from "./order.js";
import { waitingLine } from "./requests.js";
import { chats, chatMarks, keepMarks } from "./server.js";
import { alive } from "./turns.js";

export const KEY = "amc-chat-marks";
const NOT_KEPT = "AMC could not keep this. The chat stands in the list as before.";

export function inBrowser() {
  try {
    const kept = JSON.parse(localStorage.getItem(KEY) ?? "{}");
    return kept && typeof kept === "object" && !Array.isArray(kept) ? kept : {};
  } catch { return {}; } // no storage, or not ours
}

const NOT_READ = "AMC could not read how you sorted your chats. Some that you put away can stand here, and pins are missing. Load the page again.";
const ofBrowser = () => ({ marks: inBrowser(), closed: 0, problem: null, here: true });
/** `here`: the browser keeps the marks, for a person without an account here. `closed`: how many chats were closed for good. `unread`: AMC gave no answer. */
export async function loadMarks() {
  const me = getCurrentUser();
  if (me && !account(me)) return ofBrowser(); // AMC keeps marks for accounts only
  try {
    return await chatMarks();
  } catch (error) {
    if ([403, 404].includes(error?.status)) return ofBrowser();
    return { marks: {}, closed: 0, problem: NOT_READ, unread: true };
  }
}

const DAY = 86_400_000;
/** The setting list.put-away-after: nobody wrote in this chat for so many days. */
const isOld = ({ updatedAt }) => { const days = chosen("list.put-away-after"); return ["30", "90", "365"].includes(days) && Date.now() - updatedAt > Number(days) * DAY; };
/**
 * Put away by the person, or old. A question to the person must not get lost, so a chat that waits stays in the list. An old
 * chat stays too while it is open or pinned, and after "Bring it back" (`back`) until its next message.
 */
export const isAway = (task, { sorted, open }) => {
  const { away = -1, back = -1, pinned } = sorted?.marks[task.taskId] ?? {};
  if (!sorted || waitingLine(task)) return false;
  return task.revision <= away || isOld(task) && !pinned && task.taskId !== open && task.revision > back;
};
export const isPinned = (task, sorted) => sorted?.marks[task.taskId]?.pinned === true;
export const shown = ({ chats: all, sorted, open }) => all.filter((task) => !task.archived && !task.continuedBy && alive(task) && !isAway(task, { sorted, open }));

/** The box with the chats on a small window shows what the page behind it shows. */
export function drawList(api, patch) {
  const boxed = document.querySelector(".c-listpop");
  api.draw(patch);
  if (boxed) api.show(listBox(api.state), { label: "Your chats", look: "menu c-pop" });
}

export function changed(marks, changes) {
  const next = { ...marks };
  for (const [id, change] of Object.entries(changes)) {
    next[id] = Object.fromEntries(Object.entries({ ...next[id], ...change }).filter(([, value]) => value !== null));
    if (Object.keys(next[id]).length === 0) delete next[id];
  }
  return next;
}

/** Shows a change at once and keeps it after that. Returns whether AMC could keep it. */
export async function keep(api, changes) {
  const before = api.state.sorted;
  if (before.here) {
    const marks = changed(inBrowser(), changes);
    store(KEY, JSON.stringify(marks));
    drawList(api, { sorted: { ...before, marks } });
    return true;
  }
  drawList(api, { sorted: { ...before, marks: changed(before.marks, changes) } });
  try {
    await keepMarks(changes); // its answer is not used: the page may have marked something else in the meantime (news.js)
    return true;
  } catch (error) {
    drawList(api, { sorted: before });
    api.toast(error?.code?.startsWith("NATIVE_MARKS_") ? error.message : NOT_KEPT, { stay: true });
    return false;
  }
}

/** Another AI, or another try, goes on in a new chat that takes the place of the old one. The pin and the project go along. */
export async function pinAlong(api, from, to) {
  const { pinned, project } = api.state.sorted?.marks[from] ?? {};
  if (from === to || !pinned && !project) return;
  await keep(api, { ...(pinned && { [from]: { pinned: null } }), [to]: { ...(pinned && { pinned }), ...(project && { project }) } });
}

/** Another window can have sorted the list meanwhile. `before`: the page before it read its chats again. When the open chat had
 *  been read by then and nothing new was said in it, a person marked it as unread in the other window, and so it stays here. */
export async function marksAgain(api, before = api.state) {
  const sorted = await loadMarks(), { open, chat } = api.state, had = before.chat?.task;
  if (api.state.signedOut || sorted.unread || JSON.stringify(sorted) === JSON.stringify(api.state.sorted)) return;
  const marked = had?.taskId === open && had.revision === chat?.task.revision && before.sorted && !before.sorted.unread
    && before.sorted.marks[open]?.seen === undefined && sorted.marks[open]?.seen < had.revision;
  api.draw({ sorted, ...(marked && { unread: open }) });
}

/** What stands open after a chat left the list: the newest of the others, or a new one. */
export const nextOpen = (state) => shown(state).find(({ terminal }) => !terminal)?.taskId ?? "new";

const ORDER_ICONS = { days: "list", name: "edit", ai: "cloud", copies: "copy", project: "book" }, FILTER_ICONS = { all: "chat", waits: "approvals", news: "chat", folder: "folder" };
const showList = (_, button, api) => menu(api, button, "Order of your chats", html`${Object.entries(ORDERS).map(([order, words]) =>
  line(ORDER_ICONS[order], words, { act: "show-order", val: order, on: order === orderNow() }))}<h2 class="menu-head">Which chats</h2>${
  Object.entries(FILTERS).map(([only, words]) => line(FILTER_ICONS[only], words, { act: "show-only", val: only, on: only === (api.state.only ?? "all") }))}`);
/** Where the window has no room for the column, the list stood in a box, and it opens again with the choice. */
export function shownAgain(api, patch, words) {
  api.shut();
  api.draw(patch);
  if (!document.querySelector(".c-list")?.getClientRects().length) api.show(listBox(api.state), { label: "Your chats", look: "menu c-pop" });
  api.say(words);
}

/** Where chat.css has room for the column. */
const hasRoom = () => !globalThis.amcNarrow(980).matches && !globalThis.amcNarrow(560, "height").matches;
/** Draws the page with or without the column. The keyboard goes on at the button that undoes it. */
async function hideList(api, hidden) {
  const pressed = document.activeElement?.matches(".c-all, .c-hide"); // a key leaves the caret in the message
  await keepChoices({ "list.hidden": hidden });
  api.draw({});
  if (pressed) document.querySelector(hidden ? ".c-all" : ".c-hide")?.focus();
}

export const markActs = {
  /** The list comes back beside the chat. In a small window it opens in a box. */
  chats: (_, __, api) => (chosen("list.hidden") === true && hasRoom() ? hideList(api, false)
    : api.show(listBox(api.state), { label: "Your chats", look: "menu c-pop" })),
  "hide-list": (_, __, api) => hideList(api, true),
  "show-list": showList,
  async "show-order"(order, _, api) {
    await keepChoices({ "list.order": order });
    shownAgain(api, {}, ORDERS[order]);
  },
  "show-only": (only, _, api) => shownAgain(api, { only }, FILTERS[only]),
  async "put-away"(id, _, api) {
    const task = api.state.chats.find((one) => one.taskId === id) ?? api.state.chat?.task;
    api.shut();
    if (!(await keep(api, { [id]: { away: task.revision } }))) return;
    if (waitingLine(task)) { api.toast("It stays here while it waits for you."); return; }
    if (api.state.open === id) await openChat(api, nextOpen(api.state), "replaceState");
    api.toast("Put away. A new message brings it back.");
  },
  async "bring-back"(id, _, api) {
    if (!document.querySelector(".c-listpop")) api.shut();
    const task = api.state.chats.find((one) => one.taskId === id);
    if (await keep(api, { [id]: { away: null, ...(task && isOld(task) && { back: task.revision }) } })) api.toast("The chat is back in the list.");
  },
  async pin(id, _, api) {
    const pinned = isPinned({ taskId: id }, api.state.sorted);
    if (!document.querySelector(".c-listpop")) api.shut();
    if (await keep(api, { [id]: { pinned: pinned ? null : true } })) api.toast(pinned ? "The pin is off." : "Pinned. The chat stands at the top of the list.");
  },
  /** The list, or the chats that are not in it. */
  async "history-list"(_, __, api) {
    if (!document.querySelector(".c-listpop")) api.shut();
    await listAgain(api, { archived: !api.state.archived, tidy: null });
  }
};

/** Reads the list anew, or the other one of the two. */
export async function listAgain(api, patch) {
  const { archived } = { ...api.state, ...patch }, token = {};
  api.set({ readingList: token });
  const read = await chats(archived), mine = api.state.chat?.task;
  if (api.state.readingList !== token || api.state.signedOut) return;
  // The open chat can have gone on while the list was on its way.
  const list = read.map((task) => (task.taskId === mine?.taskId && task.revision < mine.revision ? mine : task));
  drawList(api, { ...patch, chats: [...list, ...api.state.chats.filter((task) => task.helperId || task.terminal)].sort((a, b) => b.updatedAt - a.updatedAt) });
}
