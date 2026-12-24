// The AI's own list of steps above the message box, and the plan that waits for the person. Both come from signed rows.
import { html } from "../look/html.js";
import { ico } from "../look/icons.js";
import { btn } from "../look/kit.js";
import { ask } from "./ask.js";
import { field, plansOpen } from "./bar.js";
import { asWords } from "./talk.js";
import { now } from "./flow.js";

/** The words of a list (src/tools/builtin/nativeToolBreadth/sessionListTool.ts): the sign it gets, and how it is read out. */
const MARKS = {
  completed: ["check", "Done"], done: ["check", "Done"], in_progress: ["open", "Now"], pending: ["", "Open"], todo: ["", "Open"], blocked: ["stopped", "Stuck"]
};
const LINE = /^\[([^\]\n]+)\]\s*(.+)$/;

/** What the list says, as steps and the lines that stand without a mark. */
export function stepsOf(text) {
  const lines = text.split("\n").map((line) => [line, LINE.exec(line)]);
  return {
    steps: lines.filter(([, found]) => found).map(([, [, state, words]]) => ({ state, words, mark: MARKS[state] ?? ["", "Open"] })),
    rest: lines.filter(([line, found]) => !found && line.trim()).map(([line]) => line)
  };
}

function onTop(steps) {
  const done = steps.filter(({ mark }) => mark[1] === "Done").length;
  if (steps.length === 0) return "The list of the AI";
  if (done === steps.length) return done === 1 ? "The step is done" : `All ${done} done`;
  const next = steps.find(({ mark }) => mark[1] === "Now") ?? steps.find(({ mark }) => mark[1] === "Open");
  return `${done} of ${steps.length} done${next ? ` · ${next.mark[1] === "Now" ? "Now" : "Next"}: ${next.words}` : ""}`;
}

/** One list: the steps of the work when the AI keeps them, else its plan. */
export function steps(task) {
  if (!task?.plans?.length || task.history?.status !== "authenticated") return "";
  const list = task.plans.find(({ kind }) => kind === "todo") ?? task.plans[0];
  const { steps: found, rest } = stepsOf(list.text);
  // A redraw keeps an open list open by its id. The finished one has another id, so it folds by itself.
  const over = found.length > 0 && found.every(({ mark }) => mark[1] === "Done");
  return html`<details class="c-plan c-work" id="${over ? "c-plan-done" : "c-plan"}"><summary>${onTop(found)}</summary>
    ${rest.map((line) => html`<p>${line}</p>`)}
    <ol class="c-todo">${found.map(({ words, mark: [icon, said] }) => html`<li data-is="${said.toLowerCase()}"><span class="c-tick">${
      icon && ico(icon, 18)}</span><span><span class="sr">${said}: </span><bdi>${words}</bdi></span></li>`)}</ol>
    <p>This is the AI’s own list. AMC has not checked it.</p>
    <p class="pro">${list.kind} · ${list.revision} · ${list.recordSha256}</p>
  </details>`;
}

/* ---- plan first, then my yes ---- */

/** The plan after its answer, folded: a person can read it again while the AI works on it. */
export const planBefore = ({ handed } = {}) => handed?.answered && handed.kind === "plan" && handed.text !== undefined && html`<details class="c-plan c-work" id="c-plan-before"><summary>The plan</summary>
  <div class="words c-text">${asWords(handed.text)}</div></details>`;

/** The plan that the last answer handed over, with the three answers of a person. Silence is never a yes. */
export function planCard(view) {
  const { task, busy, fail, stale, readOnly, declined } = view, plan = task?.handed;
  if (plan?.kind !== "plan" || plan.answered || busy || fail || stale) return "";
  if (plan.unconfirmed) return html`<p class="c-note" role="alert">${ico("alert", 18)}<span>AMC could not confirm that this answer only read. Look at what it did.</span></p>`;
  if (plan.text === undefined && task.turnEndReason === "blocked") return html`<p class="c-note" role="alert">${ico("alert", 18)}<span>AMC could not read the plan from its record. Ask the AI to say it again.</span></p>`;
  if (declined === plan.turn) return html`<p class="c-note">${ico("close", 18)}<span>You said no to this plan. Nothing was sent.</span></p>`;
  return html`<section class="pane c-handed" aria-label="The plan of the AI">${plan.text !== undefined && html`<div class="words c-text">${asWords(plan.text)}</div>`}
    ${!readOnly && plansOpen(view) && html`<div class="actions">${btn("Do it", { act: "plan-do", go: true })}${btn("Change it", { act: "plan-change" })}${btn("No", { act: "plan-no", quiet: true })}</div>
    <p class="small">It still asks you before each change.</p>`}
    ${plan.sha256 && html`<p class="pro mono">${plan.sha256}</p>`}</section>`;
}

const CHECKS = "This chat checks its work after each answer, and the checks can run commands. Plan in a chat without them.";
export const planActs = {
  "plan-first"(_, __, api) {
    const { state } = api, { task } = now(state);
    if (state.way) return api.draw({ way: undefined });
    if (state.settings?.detached) return api.toast("Work in the background cannot wait for your yes.", { stay: true });
    if (task?.validationSelection || state.settings?.validation) return api.toast(CHECKS, { stay: true });
    api.draw({ way: "plan" });
    return field()?.focus();
  },
  "plan-do"(_, __, api) {
    api.set({ way: undefined });
    return ask(api, "Do this plan.");
  },
  "plan-change": () => field()?.focus(),
  "plan-no"(_, __, api) { api.draw({ declined: api.state.chat.task.handed.turn }); }
};
