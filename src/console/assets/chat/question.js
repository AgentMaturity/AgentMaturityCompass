// The questions of the AI, with choices. They come from a signed row (src/agent/handOver.ts), and the answer goes out as
// the next message of the person. The words are the AI's own, so they stand here as plain text.
import { html } from "../look/html.js";
import { ico } from "../look/icons.js";
import { btn } from "../look/kit.js";
import { ask, refuse } from "./ask.js";
import { over } from "./turns.js";

const ownId = (index) => `c-own-${index}`;
const picked = ({ picks }, turn, index) => (picks?.turn === turn ? picks.of[index] : undefined) ?? [];
/** One question with one answer: the press on a choice sends it. */
const atOnce = (questions) => questions.length === 1 && !questions[0].multiSelect;

function one(question, index, view, questions) {
  const chosen = picked(view, view.task.handed.turn, index), now = atOnce(questions);
  return html`<fieldset><legend>${questions.length > 1 && `${index + 1}. `}<bdi>${question.question}</bdi></legend>
    ${question.multiSelect && html`<p class="small">You can choose more than one.</p>`}
    ${question.choices && html`<div class="actions">${question.choices.map((choice, at) => html`<button type="button" class="btn" data-act="question-pick"
      data-val="${index} ${at}"${!now && html` aria-pressed="${String(chosen.includes(at))}"`}><bdi>${choice}</bdi></button>`)}</div>`}
    <label for="${ownId(index)}">${question.choices ? "Something else" : "Your answer"}</label><input type="text" id="${ownId(index)}" autocomplete="off" maxlength="2000"></fieldset>`;
}

/** What the last answer asked, or "" when nothing waits for a reply. */
export function questionCard(view) {
  const { task, busy, fail, stale, readOnly } = view, asked = task?.handed;
  if (asked?.kind !== "question" || asked.answered || busy || fail || stale) return "";
  const { questions } = asked;
  if (!questions) return html`<p class="c-note" role="alert">${ico("alert", 18)}<span>AMC could not read the question from the record. Ask the AI to say it again.</span></p>`;
  if (readOnly || over(task)) return html`<section class="pane c-handed" aria-label="Questions of the AI">${questions.map(({ question }) => html`<p><bdi>${question}</bdi></p>`)}</section>`;
  return html`<form class="pane c-handed c-asks" data-act="question-answer" aria-label="Questions of the AI">${questions.map((question, index) => one(question, index, view, questions))}
    <div class="actions"><button class="btn go"><span>Answer</span></button>${btn("You decide", { act: "question-leave", quiet: true })}</div>
    <p class="small">The AI asks this, not AMC. Do not write passwords or keys here.</p>
    <p class="pro mono">${asked.sha256}</p></form>`;
}

let shown = ""; // the question that the page brought into sight
/** A question that comes, or waits in a chat that opens, stands whole in the window, also the one for a folder, a page or commands (./needed.js). Once: then the person scrolls. */
export function bringQuestion({ open, chat }) {
  const card = document.querySelector('.c-scroll :is(.c-asks, .c-handed:has([data-act="needed-no"]))'), of = card ? `${open} ${chat.task.handed.turn}` : "";
  if (card && of !== shown) card.scrollIntoView({ block: card.offsetHeight > card.closest(".c-scroll").clientHeight ? "start" : "nearest" });
  shown = of;
}

/** A choice is the AI's own text. At the start of a message a slash would call a skill, so such a choice goes out in quotes. */
const said = (choice) => (/^\s*\//.test(choice) ? `"${choice}"` : choice);

export const handedQuestionActs = {
  "question-pick"(value, _, api) {
    const { turn, questions } = api.state.chat.task.handed, [index, at] = value.split(" ").map(Number);
    const { choices, multiSelect } = questions[index];
    if (atOnce(questions)) return ask(api, said(choices[at]));
    const before = picked(api.state, turn, index), has = before.includes(at);
    const next = has ? before.filter((other) => other !== at) : multiSelect ? [...before, at] : [at];
    api.draw({ picks: { turn, of: { ...(api.state.picks?.turn === turn && api.state.picks.of), [index]: next } } });
  },
  "question-answer"(_, __, api) {
    const { turn, questions } = api.state.chat.task.handed;
    const answers = questions.map(({ choices, multiSelect }, index) => {
      const own = document.getElementById(ownId(index)).value.trim(), chosen = picked(api.state, turn, index).toSorted((a, b) => a - b).map((at) => choices[at]);
      return own && !multiSelect ? [own] : [...chosen, ...(own ? [own] : [])];
    });
    if (answers.some((answer) => answer.length === 0)) return refuse(api, questions.length === 1 ? "Choose or write an answer, or press You decide." : "Answer every question, or press You decide.");
    // The numbers say which question is meant. The words of the questions are the AI's and stay out of the person's message.
    return ask(api, questions.length === 1 ? answers[0].map(said).join("; ") : answers.map((answer, index) => `${index + 1}. ${answer.join("; ")}`).join("\n"));
  },
  "question-leave": (_, __, api) => ask(api, "You decide.")
};
