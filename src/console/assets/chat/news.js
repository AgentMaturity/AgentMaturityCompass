// Answers that nobody has read yet: a dot on the chat, a button that opens the next one, and "Mark as unread".
//
// The mark `seen` holds the number of messages whose answer the person had on the screen. AMC writes it when a question goes
// out, and takes it off when the person sees the answer. So a chat without it counts as read, and an old list gets no dots.
import { store } from "../shell.js";
import { isCovered } from "../look/coverRule.js";
import { html } from "../look/html.js";
import { ico } from "../look/icons.js";
import { openChat, opensAfter } from "./flow.js";
import { nameOfChat } from "./list.js";
import { writing } from "./live.js";
import { asksLine } from "./handed.js";
import { changed, inBrowser, KEY, keep, marksAgain, shown } from "./marks.js";
import { waitingLine } from "./requests.js";
import { chats, chatsWithAgents, checkVisit, keepMarks } from "./server.js";

const LOOK_AGAIN = 5000, AWAY = 60_000; // milliseconds
const seenIn = ({ sorted }, { taskId }) => sorted?.marks[taskId]?.seen;
/** `unread` in the state is the open chat when the person marked it, until another one is opened or its next answer begins. */
export const isNew = (task, state) => seenIn(state, task) < task.revision && !writing(task) && !waitingLine(task)
  && (task.taskId !== state.open || state.unread === task.taskId);
export const dot = html`<span class="c-dot"></span><span class="sr">Not read yet: </span>`;

let line = Promise.resolve(); // one after the other: a short answer comes before AMC has kept that the question went out
/** Nobody asked for this change, so it draws nothing and a failure says nothing. */
function note(api, changes) {
  const { sorted } = api.state;
  if (sorted.here) store(KEY, JSON.stringify(changed(inBrowser(), changes)));
  else line = line.then(() => keepMarks(changes)).catch(() => undefined);
  api.set({ sorted: { ...sorted, marks: changed(sorted.marks, changes) } });
}

/** After every drawing, and when the person comes back to the window. */
export function noteNews(api) {
  const { state } = api, task = state.chat?.task;
  if (!task || task.archived || !state.sorted || state.readOnly || state.signedOut) return;
  const seen = seenIn(state, task);
  if (writing(task)) {
    if (state.unread) api.set({ unread: null });
    if (seen !== task.revision - 1) note(api, { [task.taskId]: { seen: task.revision - 1 } });
  } else if (seen !== undefined && !document.hidden && state.unread !== task.taskId && !waitingLine(task)) note(api, { [task.taskId]: { seen: null } });
}

const waits = (task) => Boolean(waitingLine(task) || asksLine(task));
const some = (n, one, many) => (n === 0 ? "" : n === 1 ? ` ${one}` : ` ${n} ${many}`);
/** What came while the computer slept or the page was out of sight, once and in one line. The dots stay in the list. */
const missed = (ready, asking) => `While you were away:${some(ready.length, "1 answer is ready.", "answers are ready.")}${some(asking.length, "1 chat waits for you.", "chats wait for you.")}`;

/** The page follows the open chat. An answer in another one shows here: the list is read again as long as one is written,
 *  and once when the person comes back. A computer that sleeps stops this clock, so a long gap says that it slept. */
export function watchOthers(api, signal) {
  let reading = false, last = Date.now(), known = api.state.chats, theirs = chatsWithAgents(); // the list as the person left it: coming back reads it again (refresh, flow.js)
  const timer = setInterval(async () => {
    const others = (state) => state.chats.filter((task) => task.taskId !== state.open && !task.terminal && !task.helperId);
    if (reading || document.hidden) return;
    const away = Date.now() - last > AWAY;
    const left = known, leftTheirs = theirs, { me } = api;
    last = Date.now();
    known = api.state.chats;
    theirs = chatsWithAgents();
    if (api.state.archived || !away && ![...others(api.state), ...theirs].some(writing)) return;
    reading = true;
    try {
      const current = () => !signal.aborted && !api.state.signedOut && api.me === me && !api.state.archived;
      if (away) {
        await checkVisit();
        if (!current()) return;
        await marksAgain(api);
        if (!current()) return;
      }
      const now = new Map((await chats()).map((task) => [task.taskId, task]));
      if (!current()) return;
      // The open chat or another window may already have brought a later answer.
      for (const task of api.state.chats) {
        const reply = now.get(task.taskId);
        if (reply && (reply.revision < task.revision || reply.updatedAt < task.updatedAt)) now.delete(task.taskId);
      }
      const before = others(away ? { ...api.state, chats: left } : api.state), moved = before.filter((task) => { const next = now.get(task.taskId); return next && (next.state !== task.state || next.revision > task.revision); });
      const fresh = away ? [...now.values()].filter(({ taskId }) => !left.some((task) => task.taskId === taskId)) : [];
      theirs = chatsWithAgents();
      const withAgents = theirs.filter((task) => { const was = leftTheirs.find(({ taskId }) => taskId === task.taskId); return was ? was.state !== task.state || was.revision < task.revision : away; });
      if (moved.length === 0 && fresh.length === 0 && withAgents.length === 0) return;
      const ids = new Set(moved.map(({ taskId }) => taskId));
      api.draw({ chats: [...api.state.chats.map((task) => (ids.has(task.taskId) ? now.get(task.taskId) : task)), ...fresh.filter(({ taskId }) => !api.state.chats.some((task) => task.taskId === taskId))].sort((one, two) => two.updatedAt - one.updatedAt), fresh: false });
      known = api.state.chats;
      // Nobody pressed Send for the answer of a plan, so it has no mark. It counts when it came while the person was away.
      const byPlan = (task) => away && task.queue && !writing(task) && !waits(task);
      const ready = [...moved.map(({ taskId }) => now.get(taskId)), ...fresh, ...withAgents].filter((task) => isNew(task, api.state) || byPlan(task));
      const asking = [...moved.filter((task) => !waits(task)).map(({ taskId }) => now.get(taskId)), ...fresh, ...withAgents].filter(waits);
      if (away && ready.length + asking.length > 0) api.toast(missed(ready, asking), { stay: true });
      else if (ready.length > 0) api.say(isCovered() ? "New answer" : `New answer: ${ready.map((task) => nameOfChat(task, api.state.names)).join(", ")}`);
    } catch { /* the next look tells more */ } finally { reading = false; }
  }, LOOK_AGAIN);
  signal.addEventListener("abort", () => clearInterval(timer));
}

/** An answer of the open chat can wait for later again. */
export const canUnread = ({ chat: { task }, sorted, readOnly }) => Boolean(sorted) && !readOnly && !task.trial && !task.archived && !writing(task) && task.revision > 0;
export const unread = (state) => shown(state).filter((task) => isNew(task, state));
/** Above the list, as long as an answer waits to be read: the way to the next one, and the way to be done with all of them (tidy.js). */
export function toNews(state) {
  const { length } = unread(state);
  return length > 0 && html`<button type="button" class="c-act" data-act="next-new">${ico("chat", 20)}<span>${length === 1 ? "1 new answer" : `${length} new answers`}</span></button>${
    !state.readOnly && html`<button type="button" class="c-act" data-act="all-read">${ico("check", 20)}<span>${length === 1 ? "Mark it as read" : "Mark all as read"}</span></button>`}`;
}

export const newsActs = {
  async "next-new"(_, __, api) {
    const next = unread(api.state)[0];
    api.shut();
    if (next && !opensAfter(api, next.taskId)) await openChat(api, next.taskId);
  },
  async "mark-unread"(id, _, api) {
    const task = api.state.chats.find((one) => one.taskId === id) ?? api.state.chat.task;
    api.shut();
    api.set({ unread: id });
    if (await keep(api, { [id]: { seen: Math.max(task.revision - 1, 0) } })) api.toast("Marked as unread. The dot goes when you open the chat again.");
    else api.set({ unread: null });
  }
};
