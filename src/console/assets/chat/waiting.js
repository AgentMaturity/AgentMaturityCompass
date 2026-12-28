// Messages that wait while an AI still writes. Each goes out by itself when the answer before it is complete, one after the
// other. After a stop, a pause, a mistake or a reload nothing goes by itself: the person sends the first one with a press.
//
// The list is no part of the record: this window has the words, and sessionStorage keeps them for a reload. Files stand in
// the memory of the window only. In a chat with a folder the words can also go into the running work (steer.js).
import { chosen } from "../choices.js";
import { html } from "../look/html.js";
import { sendNames } from "../look/keys.js";
import { btn } from "../look/kit.js";
import { ask, clean, pack, refuse, tooLong } from "./ask.js";
import { field, keepDraft, windowKey, write } from "./bar.js";
import { now } from "./flow.js";
import { questionIn } from "./forThisChat.js";
import { moveEvery } from "./every.js";
import { mayGo } from "./menus.js";
import { notice } from "./remember.js";
import { steer } from "./steer.js";
import { over } from "./turns.js";

const MOST = 10, SEEN = 120, KIND = "amc-chat-waiting", NEXT = Symbol("the question that goes out now");
const PLACE = "Not sent yet. Only this window has these words.";

/* ---- the list of a chat: { items: [{ text, files, lost }], after }. after: the question whose answer it waits for ---- */

const lists = new Map();
function stored(key) {
  try {
    const kept = JSON.parse(sessionStorage.getItem(key) ?? "[]");
    return Array.isArray(kept) ? kept.filter(({ text }) => typeof text === "string").map(({ text, lost = [] }) => ({ text, files: [], lost })) : [];
  } catch {
    return []; // no storage in this window, or somebody changed it
  }
}
function listOf(open) {
  const key = windowKey(KIND, open);
  if (!key) return { items: [], after: null };
  if (!lists.has(key)) lists.set(key, { items: stored(key), after: null });
  return lists.get(key);
}
function keep(open, list) {
  const key = windowKey(KIND, open);
  if (!key) return;
  lists.set(key, list);
  try {
    if (!list.items.length) sessionStorage.removeItem(key);
    else sessionStorage.setItem(key, JSON.stringify(list.items.map(({ text, files, lost }) => ({ text, lost: [...lost, ...files.map(({ name }) => name)] }))));
  } catch {
    // The words still stand in this page.
  }
}
/** Another person can sign in here. */
export const emptyLists = () => lists.clear();
/** The words of this chat are gone, so none of them stays in this window. */
export const dropList = (open) => keep(open, { items: [], after: null });

/** The person goes on in another chat: a new one got its number, another AI took over, or the old one is closed. The list goes
 *  along. Messages that wait there already come first, and then the person says when they go out. */
export function moveList(from, to) {
  moveEvery(from, to);
  const list = listOf(from), there = listOf(to).items;
  if (from === to || !list.items.length) return;
  keep(from, { items: [], after: null });
  keep(to, { items: [...there, ...list.items], after: there.length ? null : list.after });
}
/** How many messages wait in this chat. */
export const waitsIn = (open) => listOf(open).items.length;
/** ask.js says which question went out. The rest of the list waits for its answer. */
export function wentOut(open, id) {
  const list = listOf(open);
  if (list.after === NEXT) keep(open, { ...list, after: id });
}

/* ---- putting a message in, and letting it go ---- */

const running = ({ sent, task }) => sent?.id ?? task?.lastClientRequestId;
/** Whether the running work can still take words. Only an AI that works with a folder looks for them between its steps. */
const takesNow = ({ task, sent, stopping }) => task?.tools === "workspace" && !task.trial && !task.queue && !stopping && !(sent && !sent.there);
const enterIsNow = (view) => takesNow(view) && chosen("keys.while-busy") === "now";

function later(api) {
  const view = now(api.state), text = clean(field().value), { files, open } = view, { items } = listOf(open);
  if (!text) return refuse(api, "Write something first.");
  if (items.length >= MOST) return refuse(api, "Ten messages wait already. Let some go out first.");
  const no = tooLong(view, text) || pack(view, text, files, view.writer).no;
  if (no) return refuse(api, no);
  keep(open, { items: [...items, { text, files, lost: [] }], after: running(view) });
  write("");
  keepDraft(open, "");
  api.draw({ typed: "", files: [], notice: "" });
  api.say("Your message waits. It goes out after this answer.");
  return undefined;
}

function sendNow(api) {
  if (api.state.files.length) return refuse(api, "A file can only go along after this answer.");
  return steer(api);
}

/** A press on Enter while the AI works. `other`: Cmd or Ctrl was held, for the other way. */
export const whileBusy = (api, other) => {
  const view = now(api.state);
  return takesNow(view) && enterIsNow(view) !== other ? sendNow(api) : later(api);
};

/** Sends the first message of the list. When AMC refuses it, it stands there again. */
async function sendFirst(api, byItself = false) {
  const { open } = api.state, { items: [first, ...items] } = listOf(open);
  if (!first) return;
  if (first.lost.length) return void change(0, null, api);
  keep(open, { items, after: NEXT });
  notice(api, first.text);
  if (await ask(api, first.text, first.files, undefined, false, byItself)) return;
  keep(open, { items: [first, ...listOf(open).items], after: null });
  if (api.state.open === open) api.draw({});
}

/** Called after every drawing. `fresh`: an answer ended in this moment, and this page followed it. */
export function sendNext(api) {
  const { state } = api, { fresh, fail, chat, pending, stale, changing, steering, two, readOnly, signedOut, open, halted } = state;
  if (!fresh || signedOut || fail || pending || stale || changing || steering || two || readOnly || !chat) return;
  const { task } = chat, { items: [first], after } = listOf(open);
  if (!first || first.lost.length || over(task) || now(state).busy) return;
  if (task.handed && !task.handed.answered) return; // written before the plan or the question was there, so it is no answer to it
  // The answer can be complete in the moment when the person presses Stop. Then nothing goes by itself either.
  if (task.turnEndReason === "complete" && task.lastClientRequestId === after && halted !== after) void sendFirst(api, true);
}

/* ---- drawing ---- */

const wait = ({ text, files, lost }, index, all) => html`<li><p>${text.length > SEEN ? `${text.slice(0, SEEN)}…` : text}</p>${files.length + lost.length > 0 && html`<p class="tiny">${
  lost.length > 0 ? `Add this again: ${lost.join(", ")}` : `With ${files.map(({ name }) => name).join(", ")}`}</p>`}
  <div><button type="button" class="c-act" data-act="wait-change" data-val="${index}" aria-label="Change waiting message ${index + 1}">Change</button>${
  all.length > 1 && index > 0 && html`<button type="button" class="c-act" data-act="wait-up" data-val="${index}" aria-label="Move up waiting message ${index + 1}">Move up</button>`}<button
    type="button" class="c-act" data-act="wait-out" data-val="${index}" aria-label="Take out waiting message ${index + 1}">Take out</button></div></li>`;

/** The list above the field. It says whether the messages go by themselves. */
export function waitingList(view) {
  const { items, after } = listOf(view.open), { length } = items;
  if (!length || view.readOnly) return "";
  const goes = view.busy && !view.stopping && after === running(view);
  return html`<div class="c-waiting" role="group" aria-label="Messages that wait"><p><strong>${length === 1 ? "1 message waits" : `${length} messages wait`}</strong>
    <span>${goes ? "The first one goes out after this answer." : view.busy ? "This does not go out by itself." : length === 1 ? "It waits for you." : "These wait for you."}</span></p>
    <ol>${items.map(wait)}</ol><p class="tiny">${PLACE}</p>${!view.busy && btn(length === 1 ? "Send it" : "Send the first one", { act: "wait-first" })}</div>`;
}

/** The buttons while an AI works, and what Enter does. */
export const busyButtons = (view) => html`<div class="c-while"><button type="button" class="c-act" data-act="later">After this answer</button>${
  takesNow(view) && html`<button type="button" class="c-act" data-act="send-now"${(view.steering || view.stale) && html` disabled`}>Send it now</button>`}</div>`;
export const busyLine = (view) => {
  const [enter, other] = sendNames();
  if (!takesNow(view)) return `${enter} keeps your message until this answer is complete. Then it goes out.`;
  return enterIsNow(view) ? `${enter} sends your message into the running work. ${other} keeps it until this answer is complete.`
    : `${enter} keeps your message until this answer is complete. ${other} sends it into the running work.`;
};

/* ---- the presses ---- */

function change(index, _, api) {
  const { open, files } = api.state, list = listOf(open), one = list.items[Number(index)];
  if (!one) return;
  keep(open, { ...list, items: list.items.filter((item) => item !== one) });
  const typed = [one.text, field().value].filter(Boolean).join("\n\n");
  write(typed);
  keepDraft(open, typed);
  api.draw({ typed, files: [...one.files, ...files] });
  field().focus();
  field().setSelectionRange(typed.length, typed.length);
  if (one.lost.length) refuse(api, `Add the file again, then send your words. After a reload AMC has only the name: ${one.lost.join(", ")}.`);
}

export const waitingActs = {
  async later(_, __, api) {
    if (!await mayGo(api)) return undefined;
    // While AMC read the files the answer can have ended. Then nothing is left to wait for.
    if (now(api.state).busy) return later(api);
    notice(api, field().value);
    return ask(api, field().value, api.state.files);
  },
  "send-now": async (_, __, api) => (await mayGo(api) ? sendNow(api) : undefined),
  "wait-first": (_, __, api) => sendFirst(api),
  "wait-change": change,
  "wait-up"(index, _, api) {
    const { open } = api.state, list = listOf(open), at = Number(index), items = [...list.items];
    if (!(at > 0) || !items[at]) return;
    items.splice(at - 1, 0, ...items.splice(at, 1));
    keep(open, { ...list, items });
    api.draw({});
    document.querySelector(`[data-act="wait-up"][data-val="${at - 1}"]`)?.focus();
    api.say(`Moved up. It is message ${at} now.`);
  },
  "wait-out"(index, _, api) {
    const { open } = api.state, list = listOf(open);
    keep(open, { ...list, items: list.items.filter((__, at) => at !== Number(index)) });
    api.draw({});
    field()?.focus();
    api.say("Taken out.");
  }
};

/* ---- earlier questions with the Up arrow ---- */

let brought = null; // { open, at, text }: the words that the last press put into the field
/** Up and Down in an empty field, or in one that still holds what the last press brought. A waiting message comes first. */
export function earlier(event, api) {
  const box = event.currentTarget, up = event.key === "ArrowUp";
  if (!up && event.key !== "ArrowDown" || event.isComposing || event.shiftKey || event.altKey || event.metaKey || event.ctrlKey) return;
  const { open } = api.state, again = brought?.open === open && brought.text === box.value && box.value !== "";
  if (!again && (!up || box.value !== "")) return;
  // In several lines the arrows move the caret first.
  if (up ? box.value.slice(0, box.selectionStart).includes("\n") : box.value.slice(box.selectionEnd).includes("\n")) return;
  const { items } = listOf(open);
  if (!again && items.length) {
    event.preventDefault();
    return change(items.length - 1, null, api);
  }
  const asked = now(api.state).turns.map(({ you }) => questionIn(you)).filter((you, at, all) => you && you !== all[at + 1]);
  const at = again ? brought.at + (up ? -1 : 1) : asked.length - 1;
  if (at < 0) return event.preventDefault();
  if (!asked[at] && !again) return;
  event.preventDefault();
  const text = asked[at] ?? "";
  brought = { open, at, text };
  write(text);
  keepDraft(open, text);
  api.set({ typed: text });
  box.setSelectionRange(text.length, text.length);
}
