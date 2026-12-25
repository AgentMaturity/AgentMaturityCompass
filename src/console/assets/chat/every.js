// `/every 10m how far is the build?`: one question again and again, while this chat is open in this window. Each one goes out like
// a question that a person types, so every limit counts. The record says that it went out by itself. Nothing of it is saved:
// a reload, another chat or the end of the window ends it. An answer that does not come ends it too.
import { html } from "../look/html.js";
import { ask, clean, refuse } from "./ask.js";
import { field, keepDraft, write } from "./bar.js";
import { HOW, lasts, readEvery } from "./everyWords.js";
import { now } from "./flow.js";
import { moment } from "./turns.js";
import { waitsIn } from "./waiting.js";

let run = null; // { open, words, every, until, left, at, timer }: at most one in a window

export const isEvery = (text) => /^\/every(?:\s|$)/.test(text.trim());

function end(api, why) {
  if (!run) return;
  clearTimeout(run.timer);
  run = null;
  api.draw({});
  api.say(why);
}
export function stopEvery() { clearTimeout(run?.timer); run = null; }
/** The chat got its number, or it goes on in a copy with another AI. */
export function moveEvery(from, to) { if (run?.open === from) run = { ...run, open: to }; }

const plan = (api, at) => {
  clearTimeout(run.timer);
  run = { ...run, at, timer: setTimeout(() => goAgain(api), Math.max(0, at - Date.now())) };
};

async function send(api, byItself) {
  const { open, words } = run;
  run = { ...run, left: run.left - 1, sending: true };
  const went = await ask(api, words, [], undefined, false, byItself);
  if (!run || run.words !== words) return;
  run = { ...run, sending: false };
  if (!went) return end(api, "AMC could not send the question, so it does not ask again.");
  if (run.left < 1) return end(api, "That was the last time.");
  if (run.open === open || open === "new") api.draw({});
}

/** Called when the time comes, and after every drawing. A message of the person that waits goes first, and so does every question for the person. */
export function goAgain(api) {
  if (!run || run.sending) return;
  const { state } = api, { open, chat, fail, signedOut, readOnly, halted } = state;
  if (signedOut || readOnly || open !== run.open) return stopEvery();
  if (fail) return end(api, "The last answer did not come, so AMC does not ask again.");
  if (!chat || now(state).busy) return;
  const { task } = chat;
  if (halted && halted === task.lastClientRequestId || task.turnEndReason && task.turnEndReason !== "complete") return end(api, "The last answer was stopped, so AMC does not ask again.");
  if (Date.now() < run.at) return;
  if (state.pending || state.stale || state.changing || state.steering || state.two || task.handed && !task.handed.answered || waitsIn(open)) return;
  if (Date.now() > run.until) return end(api, "The time is over, so AMC does not ask again.");
  plan(api, Date.now() + run.every);
  void send(api, true);
}

/** What the person typed: it begins, shows or ends the repetition. */
export async function every(api, typed) {
  const read = readEvery(clean(typed).replace(/^\/every/, "")), empty = () => { write(""); keepDraft(api.state.open, ""); api.set({ typed: "" }); };
  if (read.no) return refuse(api, read.no);
  if (read.show) return refuse(api, run ? `AMC asks again ${moment(run.at)}. /every off stops it.` : HOW);
  if (read.off) { empty(); return run ? end(api, "AMC does not ask again.") : api.toast("No question comes again here."); }
  const { ai, open, files } = api.state;
  if (!ai) return refuse(api, "Choose an AI first.");
  if (ai.helperId) return refuse(api, "This works with an AI that AMC asks itself, not with a program.");
  if (files.length) return refuse(api, "A file cannot come again. Take it out first.");
  if (now(api.state).busy) return refuse(api, "Wait until this answer is complete.");
  stopEvery();
  empty();
  run = { open, words: read.words, every: read.every, left: read.times, until: Date.now() + read.length };
  plan(api, Date.now() + read.every);
  await send(api, false);
  if (!run && !field()?.value) { write(typed); keepDraft(api.state.open, typed); } // it did not go out
  return undefined;
}

/** Above the field: what comes again, when, and how to stop it. */
export const everyLine = ({ open }) => run?.open === open && run && html`<div class="c-waiting" role="group" aria-label="A question that comes again"><p><strong>Asks again ${moment(run.at)}</strong>
    <span>${run.words.length > 80 ? `${run.words.slice(0, 80)}…` : run.words}</span></p>
  <p class="tiny">Every ${lasts(run.every)}, ${run.left === 1 ? "once more" : `${run.left} more times`}, not after ${moment(run.until).replace(/^(?:at|on) /, "")}. Leave this chat open. Each question counts like one that you type.</p>
  <div><button type="button" class="c-act" data-act="every-off">Stop asking</button></div></div>`;

export const everyActs = {
  "every-off": (_, __, api) => { end(api, "AMC does not ask again."); field()?.focus(); },
  /** From the list behind "/". */
  every: (_, __, api) => { write("/every 10m "); api.set({ typed: "/every 10m " }); keepDraft(api.state.open, "/every 10m "); field()?.focus(); }
};

/** Esc on the page itself. In an open box it closes the box. */
export const everyKeys = (event, api) => {
  if (event.key !== "Escape" || !run || event.isComposing || event.defaultPrevented || document.querySelector("dialog[open]")) return;
  end(api, "AMC does not ask again.");
};
