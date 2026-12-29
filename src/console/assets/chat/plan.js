// The AI's own list of steps above the message box, and the plan that waits for the person. Both come from signed rows.
import { STILL_ASKS } from "../approvals/smallChanges.js";
import { html } from "../look/html.js";
import { ico } from "../look/icons.js";
import { btn } from "../look/kit.js";
import { letSmall } from "./allowed.js";
import { field, plansOpen } from "./bar.js";
import { planEditor, send } from "./planEdit.js";
import { asWords } from "./talk.js";
import { afterPlan, offersSmall, stillAsks } from "./ways.js";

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

/** One list: the steps of the work when the AI keeps them, else its plan. null without one that AMC has checked. */
export const listOf = (task) => (task?.plans?.length && task.history?.status === "authenticated"
  ? task.plans.find(({ kind }) => kind === "todo") ?? task.plans[0] : null);

/** @param more what stands under the first line of the open list */
export function steps(task, more = "") {
  const list = listOf(task);
  if (!list) return "";
  const { steps: found, rest } = stepsOf(list.text);
  // A redraw keeps an open list open by its id. The finished one has another id, so it folds by itself.
  const over = found.length > 0 && found.every(({ mark }) => mark[1] === "Done");
  return html`<details class="c-plan c-work" id="${over ? "c-plan-done" : "c-plan"}"><summary>${onTop(found)}</summary>${more}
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

const SMALL = "Do it, and all small changes";

/** The plan that the last answer handed over, with the three answers of a person. Silence is never a yes. */
export function planCard(view) {
  const { task, busy, fail, stale, readOnly, declined } = view, plan = task?.handed;
  if (plan?.kind !== "plan" || plan.answered || busy || fail || stale) return "";
  if (plan.unconfirmed) return html`<p class="c-note" role="alert">${ico("alert", 18)}<span>AMC could not confirm that this answer only read. Look at what it did.</span></p>`;
  if (plan.text === undefined && task.turnEndReason === "blocked") return html`<p class="c-note" role="alert">${ico("alert", 18)}<span>AMC could not read the plan from its record. Ask the AI to say it again.</span></p>`;
  if (declined === plan.turn) return html`<p class="c-note">${ico("close", 18)}<span>You said no to this plan. Nothing was sent.</span></p>`;
  const editor = !readOnly && plansOpen(view) && planEditor(view);
  if (editor) return html`<section class="pane c-handed" aria-label="The plan of the AI">${editor}</section>`;
  return html`<section class="pane c-handed" aria-label="The plan of the AI">${plan.text !== undefined && html`<div class="words c-text">${asWords(plan.text)}</div>`}
    ${!readOnly && plansOpen(view) && html`<div class="actions">${btn("Do it", { act: "plan-do", go: true })}${offersSmall(view) && btn(SMALL, { act: "plan-do-small" })}${btn("Edit it myself", { act: "plan-edit" })}${btn("Change it", { act: "plan-change" })}${btn("More", { act: "plan-more", quiet: true })}${btn("No", { act: "plan-no", quiet: true })}</div>
    <p class="small">${stillAsks(view)}${offersSmall(view) && html` With “${SMALL}” it changes files without asking you until this chat ends, 8 hours at most. ${STILL_ASKS}`}</p>`}
    ${plan.sha256 && html`<p class="pro mono">${plan.sha256}</p>`}</section>`;
}

/** Under finished work: which changed files the plan had named (src/studio/keptToPlan.ts). It opens on a press. */
export function keptNote({ task, busy, fail, stale }) {
  const kept = task?.kept;
  if (!kept || busy || fail || stale) return "";
  const { line, named, outside, before, commands } = kept, files = (title, list) => list.length > 0 && html`<p>${title}</p>
    <ul>${list.map((path) => html`<li><bdi class="mono">${path}</bdi></li>`)}</ul>`;
  if (named.length + outside.length === 0) return html`<p class="c-note">${ico("alert", 18)}<span>${line}</span></p>`;
  return html`<details class="c-work c-kept" id="c-kept"><summary>${line}</summary>
    ${files("In the plan", named)}${files("Not in the plan", outside)}${files("Changed before there was a plan", before)}
    ${commands > 0 && html`<p>${commands === 1 ? "1 command ran." : `${commands} commands ran.`}</p>`}
    <p>This compares names. It does not judge whether the work is good. What a command or a helper changed does not show up here as a file.</p></details>`;
}

export const planActs = {
  "plan-do": (_, __, api) => send(api, "Do this plan.", afterPlan(api.state)),
  /** The same yes as at a change: AMC writes it down for this chat before the plan goes out. */
  async "plan-do-small"(_, __, api) {
    const { open } = api.state;
    if (await letSmall(api) && api.state.open === open) return planActs["plan-do"](_, __, api);
    return undefined;
  },
  "plan-change"(_, __, api) {
    api.draw({ way: "plan" });
    field()?.focus();
  },
  "plan-no"(_, __, api) { api.draw({ declined: api.state.chat.task.handed.turn }); }
};
