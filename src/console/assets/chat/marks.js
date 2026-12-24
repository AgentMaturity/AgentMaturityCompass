// How a person sorts their own list: which chats are put away. An account keeps it in AMC (src/api/chatsRouter.ts).
// Without an account on this computer the browser keeps it.
//
// A chat that was put away comes back by itself with its next message: `away` holds the number of messages it had then.
import { store } from "../shell.js";
import { openChat } from "./flow.js";
import { listBox } from "./list.js";
import { waitingLine } from "./requests.js";
import { chats, chatMarks, keepMarks } from "./server.js";
import { alive } from "./turns.js";

const KEY = "amc-chat-marks";
const NOT_KEPT = "AMC could not keep this. The chat stands in the list as before.";

function inBrowser() {
  try {
    const kept = JSON.parse(localStorage.getItem(KEY) ?? "{}");
    return kept && typeof kept === "object" && !Array.isArray(kept) ? kept : {};
  } catch { return {}; } // no storage, or not ours
}

/** `here`: the browser keeps the marks. `closed`: how many chats were closed for good. */
export async function loadMarks() {
  try {
    return await chatMarks();
  } catch { return { marks: inBrowser(), closed: 0, problem: null, here: true }; }
}

/** A question to the person must not get lost, so a chat that waits stays in the list. */
export const isAway = (task, sorted) => {
  const away = sorted?.marks[task.taskId]?.away;
  return away !== undefined && task.revision <= away && !waitingLine(task);
};
export const shown = ({ chats: all, sorted }) => all.filter((task) => !task.archived && !task.continuedBy && alive(task) && !isAway(task, sorted));

/** The box with the chats on a small window shows what the page behind it shows. */
function drawList(api, patch) {
  const boxed = document.querySelector(".c-listpop");
  api.draw(patch);
  if (boxed) api.show(listBox(api.state), { label: "Your chats", look: "menu c-pop" });
}

function changed(marks, changes) {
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
    const { marks } = await keepMarks(changes);
    api.set({ sorted: { ...api.state.sorted, marks } });
    return true;
  } catch (error) {
    drawList(api, { sorted: before });
    api.toast(error?.code?.startsWith("NATIVE_MARKS_") ? error.message : NOT_KEPT, { stay: true });
    return false;
  }
}

/** Another window can have sorted the list meanwhile. */
export async function marksAgain(api) {
  const sorted = await loadMarks();
  if (api.state.signedOut || JSON.stringify(sorted) === JSON.stringify(api.state.sorted)) return;
  api.draw({ sorted });
}

/** What stands open after a chat left the list: the newest of the others, or a new one. */
export const nextOpen = (state) => shown(state)[0]?.taskId ?? "new";

export const markActs = {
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
    if (await keep(api, { [id]: { away: null } })) api.toast("The chat is back in the list.");
  },
  /** The list, or the chats that are not in it. */
  async "history-list"(_, __, api) {
    if (!document.querySelector(".c-listpop")) api.shut();
    const archived = !api.state.archived, token = {};
    api.set({ readingList: token });
    const read = await chats(archived), mine = api.state.chat?.task;
    if (api.state.readingList !== token || api.state.signedOut) return;
    // The open chat can have gone on while the list was on its way.
    const list = read.map((task) => (task.taskId === mine?.taskId && task.revision < mine.revision ? mine : task));
    drawList(api, { archived, chats: [...list, ...api.state.chats.filter((task) => task.helperId)].sort((a, b) => b.updatedAt - a.updatedAt) });
  }
};
