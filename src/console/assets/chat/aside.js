// "Ask something aside", as /btw in the terminal: one question beside the chat, also while the AI works. It goes into a signed copy
// of the chat, so the chat itself never sees the question, and the work goes on. In a folder the copy only reads.
// The copy ends when the box is closed, unless the person keeps it as a chat.
import { chosen } from "../choices.js";
import { fill, html } from "../look/html.js";
import { ico, needle } from "../look/icons.js";
import { sends } from "../look/keys.js";
import { btn } from "../look/kit.js";
import { known, nameOf, onThisComputer } from "./ais.js";
import { clean, newNumber, pack } from "./ask.js";
import { endedBadly, kindOf, whatHappened } from "./fails.js";
import { now, openChat } from "./flow.js";
import { follow, pour, writing } from "./live.js";
import { isPrivate } from "./private.js";
import { archive, deliver } from "./send.js";
import { canMove, deleteWords, read } from "./server.js";
import { asWords } from "./talk.js";
import { over, turnsOf, wordsOnly } from "./turns.js";

/** How many questions of the chat the side question knows: all that have an answer. null: AMC cannot copy this chat. */
function toldTo({ turns, busy }) {
  const last = turns.findLast(({ during }) => !during)?.n;
  return Number.isSafeInteger(last) ? last - (busy ? 1 : 0) : null;
}
export const canAside = (view) => Boolean(view.task && !view.readOnly && !view.stale && !view.pending && !view.task.helperId && !over(view.task) && canMove(view.task)
  && toldTo(view) !== null && (view.task.tools !== "workspace" || view.can.scope?.ways?.includes("read")));

let open = null; // { id, task, stop }: the side question of this window
const place = (id) => document.getElementById(id);
const poured = pour((text) => { const box = place("c-aside-words"); if (box) fill(box, asWords(text)); });

/** The copy ends. A private chat keeps no words, and neither does its copy. */
async function letGo({ task, secret } = {}) {
  if (!task) return;
  try {
    await archive(task);
    if (secret) await deleteWords(task.taskId);
  } catch { /* it stands in the list then, and the person can close it there */ }
}
function end(keep = false) {
  const { stop, ...was } = open ?? {};
  open = null;
  stop?.();
  poured.stop();
  if (!keep) void letGo(was);
}

/** Enter asks, or what the person chose for that. */
const enterAsks = (api) => place("c-aside-in").addEventListener("keydown", (event) => {
  if (!sends(event, event.currentTarget.value, chosen("keys.send"))) return;
  event.preventDefault();
  if (!event.repeat) void askAside(undefined, undefined, api);
});

const field = () => html`<form data-act="aside-ask" class="c-aside"><label for="c-aside-in" class="sr">Your question</label>
  <textarea id="c-aside-in" rows="3" autofocus placeholder="What do you want to know?"></textarea>
  <p class="c-wrong" id="c-aside-wrong" role="alert"></p><div class="actions">${btn("Ask", { act: "aside-ask", go: true })}</div></form>`;

function aside(_, __, api) {
  const view = now(api.state);
  if (!canAside(view)) return api.toast("Ask your first question in the chat. After that you can ask something aside.");
  end();
  const { task } = view, ai = known(task);
  api.show(html`<h2 tabindex="-1">Ask something aside</h2><p>${nameOf(ai)} knows what was said in this chat. Your question and its answer stay out of the chat${
    view.busy ? ", and the work goes on" : ""}.${task.tools === "workspace" && " It may read in the folder, and changes nothing."}${!onThisComputer(ai) && " It costs as much as a question in the chat."}</p>
    <div id="c-aside-room">${field()}</div><button type="button" class="icon-btn pop-x" data-act="amc-shut" aria-label="Close">${ico("close")}</button>`, { label: "Ask something aside", look: "ask c-asidebox" });
  enterAsks(api);
  // However the box closes, the copy ends with it. The list that this box came from says so late that it has closed.
  const box = place("c-aside-room").closest("dialog"), gone = () => {
    if (place("c-aside-room")) return;
    box.removeEventListener("close", gone);
    end();
  };
  box.addEventListener("close", gone);
  return undefined;
}

async function askAside(_, __, api) {
  const box = place("c-aside-in"), text = clean(box.value), wrong = (why) => { place("c-aside-wrong").textContent = why; box.focus(); };
  if (!text) return wrong("Write a question first.");
  const view = now(api.state), { task, turns } = view, ai = known(task), { body, no } = pack(api.state, text, [], ai);
  if (no) return wrong(no);
  if (!canAside(view)) return wrong("AMC cannot copy this chat now. Ask it in the chat.");
  const upTo = toldTo(view), id = newNumber(), ours = () => open?.id === id && Boolean(place("c-aside-room")), folder = task.tools === "workspace";
  open = { id, task: null, secret: isPrivate(view) };
  fill(place("c-aside-room"), html`<p class="c-asked">${text}</p><p class="c-who" id="c-aside-who"><span class="c-needle">${needle(22)}</span><strong>${nameOf(ai)}</strong><span>is getting ready</span></p>
    <div class="words c-text" id="c-aside-words"></div><div class="actions" id="c-aside-do"></div>`);
  const ended = (say, fail) => {
    if (!ours()) return;
    poured.stop();
    fill(place("c-aside-who"), html`<strong>${nameOf(ai)}</strong>`);
    fill(place("c-aside-words"), fail ? html`<p>${fail}</p>` : asWords(say));
    fill(place("c-aside-do"), html`${btn("Ask another", { act: "aside-more" })}${!fail && btn("Keep it as a chat", { act: "aside-keep", quiet: true })}`);
    api.say(fail ? `${nameOf(ai)} gave no answer.` : `${nameOf(ai)} answered.`);
  };
  try {
    const goes = wordsOnly(turns.filter(({ n }) => n !== null && n <= upTo)) ? "words" : "written", { taskId } = task;
    const copy = await deliver({ id: newNumber(), copy: newNumber(), upTo, beside: true, goes, ai, words: body, ...(folder && { way: "read" }) }, api.state.chat.task);
    if (!ours()) return void letGo({ task: copy, secret: isPrivate(view) }); // the box was closed while AMC made the copy
    open.task = copy;
    const read1 = (chat) => {
      const { task: other } = chat, last = turnsOf(chat.events, other).at(-1), bad = endedBadly(other, last) ?? (last?.say ? null : "unknown");
      open.task = other;
      ended(last?.say, bad && whatHappened(bad, ai));
    };
    if (!writing(copy)) return read1(await read(copy.taskId));
    const following = follow(copy.taskId, {
      words: (words) => { if (!ours()) return; poured.to(words); fill(place("c-aside-who"), html`<strong>${nameOf(ai)}</strong><span>is writing</span>`); }, held: () => undefined, lost: () => undefined,
      seen: (chat) => { if (ours() && !writing(chat.task)) { following.stop(); read1(chat); } }
    }, copy.revision);
    open.stop = following.stop;
    if (api.state.open !== taskId) end();
  } catch (error) {
    ended("", whatHappened(kindOf(error, ai), ai));
  }
  return undefined;
}

export const asideActs = {
  aside, "aside-ask": askAside,
  "aside-more"(_, __, api) {
    end();
    fill(place("c-aside-room"), field());
    enterAsks(api);
    place("c-aside-in").focus();
  },
  async "aside-keep"(_, __, api) {
    const { task } = open;
    end(true);
    api.shut();
    await openChat(api, task.taskId);
  }
};
