// A whole chat goes on in a new one, with its steps: a chat of the terminal, and a chat with a folder, also after the rules of
// the folder changed.
import { waitForPage } from "../api.js";
import { html } from "../look/html.js";
import { btn } from "../look/kit.js";
import { ask, newNumber } from "./ask.js";
import { field, goesOnIn, keepDraft, write } from "./bar.js";
import { now, openChat, put, sameScope } from "./flow.js";
import { pinAlong } from "./marks.js";
import { act, canForget, canMove, chats, goOnHere, terminalChats } from "./server.js";
import { agent } from "./taskAddress.js";
import { planned } from "./toolPick.js";
import { over, stepsStay, wordsOnly } from "./turns.js";

const tries = new Map(); // the number of a request whose answer got lost, by the number of the chat: a second press makes no second copy
const made = new WeakMap(); // the number of the copy, by the chat as this page read it: AMC made it and could not open it, so a second press opens it

/** Says why no copy was made, with the way that is left. */
const noCopy = (api, why) => api.ask("AMC did not copy this chat", why, html`${btn("Close", { act: "amc-shut" })}${btn("New chat", { act: "new", go: true, icon: "plus" })}`);

/** Shows the line that an open copy begins with: `words`, and what stayed behind when it has only the words. `turns`: what was to be copied from the chat `id`. */
export function beginsWith(api, words, turns, id) {
  const more = wordsOnly(now(api.state).turns) && ["steps", "pictures"].filter((what) => turns.some((turn) => turn[what].length > 0)).join(" and ");
  const said = more ? `${words} This chat has your questions and the finished answers. The ${more} stayed in the old chat.` : words;
  const line = more ? html`${said} ${btn("Open the old chat", { act: "open", val: id, quiet: true })}` : words;
  api.draw({ next: line });
  field()?.closest(".c-talk")?.querySelector(".c-mark:last-child")?.scrollIntoView({ block: "nearest" }); // under a long answer it is out of sight
  if (more) api.toast(said);
  return line;
}

/** Asks AMC for the copy and puts it into the list. Returns its number, or nothing when it did not come and the person read why. */
async function make(api, send, from, replaces, current) {
  const id = from.taskId;
  if (!tries.has(id)) tries.set(id, newNumber());
  api.draw({ changing: true });
  api.toast("AMC copies the chat. This takes some seconds.");
  let copy;
  try {
    copy = await send(tries.get(id));
  } catch (error) {
    api.draw({ changing: false });
    const refused = error?.code?.startsWith("NATIVE_");
    if (refused) tries.delete(id);
    if (!current()) return;
    if (!refused) throw error;
    noCopy(api, error.message);
    return;
  }
  tries.delete(id);
  api.draw({ changing: false });
  if (!current()) return;
  if (copy.state === "failed") { noCopy(api, copy.error); return; }
  made.set(from, copy.taskId);
  if (replaces || over(from)) goesOnIn(id, copy.taskId); // before the old chat leaves the list. A finished one has no place for words
  if (replaces) {
    await pinAlong(api, id, copy.taskId);
    if (!current()) return;
  }
  api.set({ chats: put(api.state.chats, copy, replaces && id) });
  return copy.taskId;
}

/** Copies the open chat, or `task` of the list, and opens the copy. `replaces`: the copy takes the place of the chat in the list.
 *  Returns the line that the copy begins with, once it is open. */
export async function copyWhole(api, send, { task, replaces = false, next: words }) {
  const { chat, changing, open } = api.state, from = task ?? chat.task, id = from.taskId, me = api.me, here = open === id, turns = here ? now(api.state).turns : [];
  if (changing) return;
  const current = () => !api.state.signedOut && api.me === me && api.state.chat?.task.taskId === chat?.task.taskId; // the page can read the open chat again meanwhile, and `task` need not be open
  api.shut();
  const copy = made.get(from) ?? await make(api, send, from, replaces, current);
  if (!copy) return;
  await openChat(api, copy, replaces && here ? "replaceState" : "pushState", false, replaces && here);
  if (api.state.signedOut || api.me !== me || api.state.open !== copy || api.state.chat?.task.taskId !== copy || over(api.state.chat.task)) return;
  const line = beginsWith(api, words, turns, id);
  if (line === words) api.toast(words);
  return line;
}

/** "New chat from here" in the menu of a chat with a folder. */
export const forkWhole = (api) => copyWhole(api, (clientRequestId) => act(api.state.chat.task, "fork", { clientRequestId, whole: true }),
  { next: "A new chat from here. The old one stays as it is." });

/** The signed list of tools is another one than when this chat began, or the Setup of its agent names fewer. It cannot go on, but its copy takes the list of today. */
const otherRules = (task, can) => task.tools === "workspace" && !can.demo && can.scope.ready && (task.toolsDigest !== can.scope.digest
  || planned(can) && Boolean(task.toolNames?.some((name) => !can.scope.chatTools?.includes(name))));
const rulesChanged = ({ task, turns, can, readOnly, stale, busy }) => !readOnly && !stale && !busy && Boolean(task?.sessionId) && turns.length > 0
  && canMove(task) && !over(task) && otherRules(task, can);

/** What the AI needed at the end of its last answer while it was closed in the folder (src/agent/handOver.ts): a command, a web page, or a folder outside this one. Null: nothing. */
export const wanted = (task = {}) => {
  const { handed } = task;
  if (over(task) || handed?.unconfirmed) return null;
  const { command, page, folder, question: reason } = (handed?.kind === "question" && !handed.answered && handed.questions?.[0]) || {};
  return command ? { kind: "command", text: command, reason } : page ? { kind: "page", text: page, reason } : folder ? { kind: "folder", text: folder, reason } : null;
};
/** Whether that is open in the folder now. This chat gets it in a copy. */
export const openNow = ({ task, can }) => {
  const need = wanted(task ?? undefined), tool = (name) => can?.scope?.tools?.find((one) => one.name === name);
  return need?.kind === "command" ? Boolean(tool("bash")) : need?.kind === "page" ? Boolean(tool("web_fetch")?.hosts?.includes(new URL(need.text).hostname))
    : need?.kind === "folder" && Boolean(tool("folder_read")?.folders?.includes(need.text));
};

/** This person can let the chat go on in a copy that takes its place. */
export const canCopy = ({ task, readOnly }) => Boolean(task) && !readOnly && canMove(task) && !over(task);
const inCopy = (view) => `It can go on in a copy with ${stepsStay(view) ? "your questions and the finished answers. The steps stay in this chat" : "all that was said"}. The copy takes its place in the list.`;

/** Stands in the message bar in place of the reason why nothing can be sent. Where the AI needed something that is open now, its paper says how the chat goes on (./needed.js). */
const whatChanged = ({ task, can }) => task.toolsDigest === can.scope.digest ? "The tools of this agent" : "The rules for this folder";
export const newRules = (view) => !openNow(view) && rulesChanged(view) && (view.fail?.kind === "newRules" ? html`<p class="c-goes" id="roleGateNote">${whatChanged(view)} changed. Above stands how this chat goes on.</p>` : html`<p class="c-goes" id="roleGateNote">${whatChanged(view)} changed since this chat began.
  ${inCopy(view)}</p>
  <div class="actions">${btn("Go on under the new rules", { act: "new-rules", go: true, off: view.changing, busy: Boolean(view.copyingRules) && view.copyingRules === view.task.taskId })}</div>`);

const LATER = "amc.long.";
const later = ({ task: { taskId }, longLeft }) => { try { return longLeft === taskId || localStorage.getItem(LATER + taskId) !== null; } catch { return false; } };

/** Above the field, from half of the length on that AMC can open, until the person chose. A copy for one of the reasons above helps here too, so it comes first. */
export const growsLong = (view) => view.task?.history?.long && !view.stale && canCopy(view)
  && !openNow(view) && !rulesChanged(view) && !later(view)
  && html`<div class="c-waiting" role="group" aria-label="This chat gets too long"><p><strong>This chat will soon be too long for AMC.</strong> <span>${inCopy(view)}</span></p>
  <div class="actions">${btn("Go on in a copy", { act: "copy-long", off: view.changing || view.busy })}${btn("Not now", { act: "long-later", quiet: true })}</div></div>`;

/** AMC cannot open this chat any more (NATIVE_CHAT_TOO_LONG). Its copy is much shorter, and its row of the list has all that the request needs. */
export async function tellFull(api, id) {
  if (api.state.open === id) await openChat(api, "new"); // it was open while it grew
  const { chats: all = [], readOnly } = api.state, task = all.find(({ taskId }) => taskId === id), next = task?.continuedBy, fits = canCopy({ task, readOnly });
  api.ask("This chat is full.", `AMC cannot open it any more, but its record is whole. ${fits ? "It can go on in a copy with all that was said. The copy takes its place in the list." : ""}`,
    next ? btn("Open the next chat", { act: "open", val: next, go: true }) : fits ? btn("Go on in a copy", { act: "copy-full", val: id, go: true }) : btn("Close", { act: "amc-shut" }));
}

/** The chats of the terminal come after the others. Only an account on this computer gets them. */
export async function addTerminal(api) {
  if (api.state.readOnly || !canForget(api.state.sorted)) return;
  const scope = api.state.can?.scope, before = api.state.readFolders;
  const current = () => !api.state.signedOut && sameScope(scope, api.state.can?.scope);
  const { tasks, notes, problem, readFolders } = await terminalChats(current).catch((error) => error.code === "NATIVE_TAMPERED" ? { tasks: [], notes: [], problem: error.message }
    : { tasks: [], notes: ["AMC could not read the chats of the terminal. Load the page again."] });
  if (!current()) return;
  if (tasks.length + notes.length === 0 && !problem && !readFolders && !before) return;
  // A chat left while the list was on its way can have a newer read.
  api.draw({ chats: [...api.state.chats.filter((task) => !task.terminal), ...tasks].sort((one, two) => two.updatedAt - one.updatedAt), terminalNotes: notes, terminalProblem: problem,
    readFolders: before === api.state.readFolders ? readFolders : { ...readFolders, ...api.state.readFolders } });
}

/** Stands in place of the message bar below a chat of the terminal. */
export const terminalEnd = ({ task, turns, changing }) => html`<div class="pane c-over"><p>This chat was begun in the terminal. To go on here, AMC copies it${
    stepsStay({ task, turns }) && " with your questions and the finished answers. The steps stay there"}. The one in the terminal stays as it is.</p><div class="actions">${btn("Copy the command for the terminal", { act: "amc-copy", icon: "copy",
    val: `amc session open ${task.taskId}${agent() === "default" ? "" : ` --agent ${agent()}`}` })}${btn("Go on here", { act: "go-on-here", go: true, icon: "chat", off: changing })}</div></div>`;

/** Nobody writes into the chat that a plan made, so the words of the person begin a new one that has its answer. */
export const planEnd = (view) => view.task?.queue?.plan && !view.busy && !view.stale && !view.readOnly && canMove(view.task) && view.turns.some(({ n }) => n !== null)
  && html`<form class="pane c-over" data-act="after-plan"><p>AMC asked this by itself, by your plan. What you write here begins a new chat that has this answer.</p>
    <label class="sr" for="c-after">Your message</label><textarea id="c-after" name="words" rows="2" required placeholder="Ask about this answer">${view.afterPlan ?? ""}</textarea>
    <div class="actions"><button type="submit" class="btn go"${view.changing && html` disabled`}>Send</button>${btn("New chat", { act: "new" })}</div></form>`;

export const wholeActs = {
  async "after-plan"(_, form, api) {
    const words = form.elements.words.value.trim(), { task } = api.state.chat;
    if (!words) return;
    api.set({ afterPlan: words }); // they stand there again when AMC could not make the new chat
    const line = await copyWhole(api, (clientRequestId) => act(task, "fork", { clientRequestId, whole: true, ...(otherRules(task, api.state.can) && { newTools: true }) }),
      { next: "A new chat with the answer of your plan. The old one stays as it is." });
    if (!line) return;
    const copy = api.state.open;
    api.set({ afterPlan: "" });
    if (await ask(api, words, []) === false && api.state.open === copy) { write(words); keepDraft(copy, words); }
  },
  "go-on-here": (_, __, api) => copyWhole(api, (clientRequestId) => goOnHere(api.state.chat.task.taskId, clientRequestId),
    { replaces: true, next: "From here the chat goes on on this page." }),
  /** A question that AMC refused because of the new rules goes out in the copy, with what the person chose for it. What they typed since then stays in the field. */
  async "new-rules"(_, __, api) {
    const { sent, fail, way, beforePlan, tune, web, open } = api.state, held = fail && sent && !sent.there && sent;
    if (api.state.copyingRules || !rulesChanged(now(api.state))) return;
    // The first redraw replaces the pressed button. Keep the busy mark until the copy opens.
    api.set({ copyingRules: open });
    const line = await copyWhole(api, (clientRequestId) => act(api.state.chat.task, "fork", { clientRequestId, whole: true, newTools: true, replaces: true }), { replaces: true, next: "From here the new rules count." })
      .finally(() => {
        api.set({ copyingRules: null });
        if (api.state.open === open) api.draw({});
      });
    // What a set-up, or the person, left out for this chat alone stays out (hadAll in src/studio/nativeTaskTools.ts).
    const { can, chat } = api.state, fewer = line && can.scope.chatTools?.some((name) => !chat.task.toolNames?.includes(name));
    if (fewer) api.draw({ next: html`${line} This chat keeps fewer tools than a new one has.` });
    // Reopening the copy already put the whole draft in the field. Only an uninterrupted opening sends it, and no page that is being left.
    if (!line || !held || !await waitForPage() || api.state.heldQuestion !== held.text) return;
    const copy = api.state.open, rest = field()?.value ?? api.state.typed ?? "";
    api.set({ way, beforePlan, tune, web, heldQuestion: null });
    const went = await ask(api, held.text, held.files, undefined, false, false, false, true);
    if (went === false && api.state.open === copy) {
      const typed = [held.text, rest].filter(Boolean).join("\n\n");
      write(typed);
      keepDraft(copy, typed);
      api.draw({ typed });
    }
  },
  "copy-long": (_, __, api) => copyWhole(api, (clientRequestId) =>
    act(api.state.chat.task, "fork", { clientRequestId, whole: true, replaces: true }), { replaces: true, next: "From here the chat goes on in this copy." }),
  /** Also a chat that is not open here, with the revision that AMC has now. */
  async "copy-full"(id, _, api) {
    const task = (await chats()).find(({ taskId }) => taskId === id);
    if (!task) return tellFull(api, id);
    return copyWhole(api, (clientRequestId) => act(task, "fork", { clientRequestId, whole: true, replaces: true, ...(otherRules(task, api.state.can) && { newTools: true }) }),
      { task, replaces: true, next: "From here the chat goes on in this copy." });
  },
  "long-later"(_, __, api) {
    const longLeft = api.state.chat.task.taskId;
    try { localStorage.setItem(LATER + longLeft, "1"); } catch { /* without a store it counts for this page */ }
    api.draw({ longLeft });
    field()?.focus();
  }
};
