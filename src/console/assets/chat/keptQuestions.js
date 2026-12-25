// Questions that a person keeps to ask them again: "Keep" under an own question, and `/` in an empty message to use one.
// A word in square brackets is a blank: the first one is marked, Tab goes to the next one. AMC never sends one by itself.
// They can hold private words, so they stand in the account and this browser keeps no copy of them.
import { getCurrentUser } from "../api.js";
import { fill, html } from "../look/html.js";
import { btn, line } from "../look/kit.js";
import { ico } from "../look/icons.js";
import { keepFromChat } from "../skillForm.js";
import { madeUp } from "./ais.js";
import { clean } from "./ask.js";
import { field, keepDraft, write } from "./bar.js";
import { now } from "./flow.js";
import { questionIn } from "./forThisChat.js";
import { keepQuestions, keptQuestions } from "./server.js";

const MOST = 50, LONGEST = 500; // as src/settings/register/page.ts says it
/** [customer] is a blank. [the page](https://…) is a link. */
const BLANK = /\[(?=[^\]]*[^\]\s])[^[\]\n]{1,60}\](?!\()/g;

let shown = [], asked = ""; // the questions of the open list, and the words that AMC asked about
const waiting = new Map(); // chat → the blanks of the question that stands in its field
export function forgetQuestions() { shown = []; asked = ""; waiting.clear(); }

/** Only an account keeps something. */
export const canKeep = () => getCurrentUser()?.settings !== undefined;
export const ownQuestions = () => (canKeep() ? keptQuestions().catch(() => []) : []);

/* ---- the list ---- */

export function questionLines(list) {
  shown = list;
  return list.map((text, index) => html`<div class="pop-lines c-mine">${line("chat", text, { act: "question", val: index, cls: "c-offer" })}
    <button type="button" class="icon-btn" data-act="question-out" data-val="${index}" aria-label="Take out: ${text}">${ico("close", 18)}</button></div>`);
}

function use(index, _, api) {
  const text = shown[index], { open } = api.state;
  api.shut();
  const box = field(), before = /^\/\S*$/.test(box.value) ? "" : box.value.trimEnd(), start = before ? `${before}\n\n` : "";
  write(start + text);
  keepDraft(open, start + text);
  api.set({ typed: start + text });
  waiting.set(open, text.match(BLANK) ?? []);
  box.focus();
  if (!mark(box, start.length)) box.setSelectionRange(box.value.length, box.value.length);
}

async function takeOut(index, button, api) {
  const text = shown[index];
  await keepQuestions((await keptQuestions()).filter((one) => one !== text));
  button.closest(".c-mine")?.remove();
  document.querySelector("#pop [data-seek], #pop .menu-head")?.focus();
  api.say("The question is out of your list.");
}

/* ---- blanks ---- */

/** Marks the next blank from a place on, so that the next letter takes its place. */
function mark(box, from) {
  const next = [...box.value.matchAll(BLANK)].find(({ index }) => index >= from);
  if (next) box.setSelectionRange(next.index, next.index + next[0].length);
  return Boolean(next);
}

/** Tab in the field. After the last blank it goes on through the page, as everywhere. */
export function nextBlank(event, api) {
  if (event.key !== "Tab" || event.shiftKey || event.ctrlKey || event.altKey || event.metaKey || event.isComposing) return;
  if (waiting.has(api.state.open) && mark(event.currentTarget, event.currentTarget.selectionEnd)) event.preventDefault();
}

/** Before a question goes out: true when a blank is still open and AMC did not ask about these words yet. */
export function blankLeft(api) {
  const { open } = api.state, box = field(), left = waiting.get(open)?.find((one) => box?.value.includes(one));
  if (left && asked !== box.value) {
    asked = box.value;
    api.toast(`There is still a blank: ${left}. Fill it, or send it as it is.`);
    box.focus();
    mark(box, 0);
    return true;
  }
  asked = "";
  waiting.delete(open);
  return false;
}

/* ---- "Keep" ---- */

const oneLine = (text) => clean(text.replace(/\s+/g, " "));

/** The way to a skill, for the words that are too long: only an owner can keep one, and only from a complete answer. */
function tooLong(words, { can, task, readOnly }, { n, say, ...turn }) {
  const skill = can.owner && !readOnly && n && say && !task.trial && !task.queue && !madeUp(task) && !madeUp(turn);
  return html`That is too long for a kept question. ${skill ? html`<a href="${keepFromChat(task.taskId, n, task.agentId)}">Keep it as a skill instead</a>.`
    : `Take out ${words.length - LONGEST} letters.`}`;
}

function box(index, _, api) {
  const view = now(api.state), turn = view.turns[index], words = oneLine(questionIn(turn.you));
  api.show(html`<h2 tabindex="-1">Keep this question</h2><p>To use it again, type / in an empty message.</p>
    <div class="c-name"><label for="c-keep">Your question</label><textarea id="c-keep" rows="4" autofocus>${words}</textarea>
    <p class="tiny">Does a word change each time? Write it in square brackets, for example [customer]. AMC marks it for you to fill in.</p>
    <p id="c-keep-no" role="alert">${words.length > LONGEST && tooLong(words, view, turn)}</p>
    <div class="actions">${btn("Keep this question", { act: "keep-words", val: index, go: true })}${btn("Not now", { act: "amc-shut", quiet: true })}</div></div>`,
  { label: "Keep this question", look: "ask" });
}

async function keep(index, _, api) {
  const place = () => document.getElementById("c-keep"), words = oneLine(place().value), view = now(api.state);
  const no = (why) => fill(document.getElementById("c-keep-no"), why);
  if (!words) return no(html`Write something first.`);
  if (words.length > LONGEST) return no(tooLong(words, view, view.turns[index]));
  const list = await keptQuestions(), here = list.includes(words);
  if (!place()) return undefined; // closed meanwhile
  if (!here && list.length >= MOST) return no(html`You keep ${MOST} questions already. Type / in an empty message and take one out.`);
  if (!here) await keepQuestions([words, ...list]);
  api.shut();
  return api.toast(here ? "You keep this question already." : "Kept. Type / in an empty message to use it.");
}

export const questionActs = { "keep-question": box, "keep-words": keep, question: use, "question-out": takeOut };
