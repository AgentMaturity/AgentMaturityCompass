// `/every 10m how far is the build?`: one question again and again, while this chat is open in this window. Each one goes out like
// a question that a person types, so every limit counts. The record says that it went out by itself. Nothing of it is saved:
// a reload, another chat or the end of the window ends it. An answer that does not come ends it too, and so does a chat that
// needs a look from the person. A chat that AMC let rest starts again for the next question. In a chat that its person paused
// the repetition ends: this page read it, or AMC refuses the question. When AMC ends it, a note on the page says why.
import { html } from "../look/html.js";
import { ask, clean, refuse } from "./ask.js";
import { field, keepDraft, write } from "./bar.js";
import { HOW, lasts, readEvery } from "./everyWords.js";
import { now } from "./flow.js";
import { RESTS, setupProblem } from "./setup.js";
import { moment } from "./turns.js";
import { waitsIn } from "./waiting.js";

let run = null; // { id, open, words, every, until, left, at, timer }: at most one in a window

export const isEvery = (text) => /^\/every(?:\s|$)/.test(text.trim());

const PAUSED = "You paused this chat, so AMC does not ask again.";
/** The close button of a note that stays, or null. Each such note has its own. */
const closer = () => document.querySelector('#toast:not([hidden]) [data-act="amc-quiet"]');

/** When AMC ends it, the reason stays at the bottom of the window until the person closes it. `quiet`: the voice is enough,
 *  because the person ended it, or because the question that just went out left a note there that says more. */
function end(api, why, quiet = false) {
  if (!run) return;
  clearTimeout(run.timer);
  run = null;
  api.draw({});
  if (quiet) api.say(why); else api.toast(why, { stay: true }); // the note is read aloud too
}
export function stopEvery() { clearTimeout(run?.timer); run = null; }
/** The chat got its number, or it goes on in a copy with another AI. A new chat is another chat, so there it ends. */
export function moveEvery(from, to) {
  if (run?.open !== from || from === to) return;
  if (to === "new") stopEvery(); else run = { ...run, open: to };
}

const plan = (api, at) => {
  clearTimeout(run.timer);
  run = { ...run, at, timer: setTimeout(() => goAgain(api), Math.max(0, at - Date.now())) };
};

async function send(api, byItself) {
  const { id, open, words } = run, before = closer();
  run = { ...run, left: run.left - 1, sending: true };
  const went = await ask(api, words, [], undefined, false, byItself);
  if (run?.id !== id) return;
  run = { ...run, sending: false };
  if (!went && byItself && api.state.chat?.task.pausedByPerson) return end(api, PAUSED);
  if (!went) { end(api, "AMC could not send the question, so it does not ask again.", true); return false; }
  const note = closer();
  if (run.left < 1) return end(api, "That was the last time, so AMC does not ask again.", note !== null && note !== before);
  if (run.at > run.until || Date.now() > run.until) return end(api, "There is no time for another question.");
  if (run.open === open || open === "new") api.draw({});
}

/** Called when the time comes, and after every drawing. A message of the person that waits goes first, and so does every question for the person.
 *  When the chat needs a look from the person, the repetition ends, as with the list (goOn.js). A chat that only rests (RESTS) needs none:
 *  AMC starts it for the question. This page judges by what it read last. AMC itself refuses the question when the chat is paused. */
export function goAgain(api) {
  if (!run || run.sending) return;
  const { state } = api, { open, chat, fail, signedOut, readOnly, halted } = state;
  if (signedOut || readOnly || open !== run.open) return stopEvery();
  if (fail) return end(api, "The last answer did not come, so AMC does not ask again.");
  if (!chat || now(state).busy) return;
  const { task } = chat;
  if (task.pausedByPerson && !state.pending) return end(api, PAUSED);
  if (halted && halted === task.lastClientRequestId || task.turnEndReason && task.turnEndReason !== "complete") return end(api, "The last answer was stopped, so AMC does not ask again.");
  if (Date.now() < run.at) return;
  if (state.pending || state.stale || state.changing || state.steering || state.two || task.handed && !task.handed.answered || waitsIn(open)) return;
  if (Date.now() > run.until) return end(api, "The time is over, so AMC does not ask again.");
  if (setupProblem(state).replace(RESTS, "")) return end(api, "This chat needs a look from you, so AMC does not ask again.");
  plan(api, Date.now() + run.every);
  void send(api, true);
}

/** What the person typed: it begins, shows or ends the repetition. */
export async function every(api, typed) {
  const read = readEvery(clean(typed).replace(/^\/every/, "")), empty = () => { write(""); keepDraft(api.state.open, ""); api.set({ typed: "" }); };
  if (read.no) return refuse(api, read.no);
  if (read.show) return refuse(api, run ? `AMC asks again ${moment(run.at)}. /every off stops it.` : HOW);
  if (read.off) { empty(); return run ? end(api, "AMC does not ask again.", true) : api.toast("No question comes again here."); }
  const { ai, open, files } = api.state;
  if (!ai) return refuse(api, "Choose an AI first.");
  if (ai.helperId) return refuse(api, "This works with an AI that AMC asks itself, not with a program.");
  if (files.length) return refuse(api, "A file cannot come again. Take it out first.");
  if (now(api.state).busy) return refuse(api, "Wait until this answer is complete.");
  stopEvery();
  empty();
  run = { id: Symbol(), open, words: read.words, every: read.every, left: read.times, until: Date.now() + read.length };
  plan(api, Date.now() + read.every);
  const sent = await send(api, false);
  if (sent === false && api.state.open === open && !field()?.value) { write(typed); keepDraft(api.state.open, typed); } // it did not go out
  return undefined;
}

/** Above the field: what comes again, when, and how to stop it. */
export const everyLine = ({ open }) => run?.open === open && run && html`<div class="c-waiting" role="group" aria-label="A question that comes again"><p><strong>Asks again ${moment(run.at)}</strong>
    <span>${run.words.length > 80 ? `${run.words.slice(0, 80)}…` : run.words}</span></p>
  <p class="tiny">Every ${lasts(run.every)}, ${run.left === 1 ? "once more" : `${run.left} more times`}, not after ${moment(run.until).replace(/^(?:at|on) /, "")}. Leave this chat open. Each question counts like one that you type.</p>
  <div><button type="button" class="c-act" data-act="every-off">Stop asking</button></div></div>`;

export const everyActs = {
  "every-off": (_, __, api) => { end(api, "AMC does not ask again.", true); field()?.focus(); },
  /** From the list behind "/". */
  every: (_, __, api) => { write("/every 10m "); api.set({ typed: "/every 10m " }); keepDraft(api.state.open, "/every 10m "); field()?.focus(); }
};

/** Esc on the page itself. In an open box it closes the box. */
export const everyKeys = (event, api) => {
  if (event.key !== "Escape" || !run || event.isComposing || event.defaultPrevented || document.querySelector("dialog[open]")) return;
  end(api, "AMC does not ask again.", true);
};
