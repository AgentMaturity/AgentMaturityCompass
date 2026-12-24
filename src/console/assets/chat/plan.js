// The AI's own list of steps, above the message box. It reads `task.plans`, which holds only signed lists.
import { html } from "../look/html.js";
import { ico } from "../look/icons.js";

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
