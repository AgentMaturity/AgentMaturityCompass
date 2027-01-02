// Where the work of a chat stands, said from the record and without an AI: when, what the person asked last, how many
// files changed, what is open on the list of the AI, and what waits. After some hours it stands above the message box by
// itself, and /recap shows it at any time. Only a press asks the AI for more.
import { apiNativeRequest } from "../api.js";
import { clock, day } from "../look/dates.js";
import { html } from "../look/html.js";
import { btn } from "../look/kit.js";
import { ask } from "./ask.js";
import { now } from "./flow.js";
import { count } from "./goOn.js";
import { firstWords } from "./list.js";
import { waitingLine } from "./requests.js";
import { dayOf, over } from "./turns.js";
import { changesLink } from "./workView.js";

/** The same words as in the terminal (src/setup/whereItStands.ts). */
const MORE = "What happened here? In at most five short lines: what I wanted, what is done, and what is still open.";
const AWAY = 3 * 3_600_000, ENOUGH = 3; // milliseconds, questions
const key = ({ taskId, revision }) => `${taskId} ${revision}`;
const calm = ({ turns, task, busy, fail, two, stale, pending }) => Boolean(task && turns.at(-1)?.at) && !busy && !fail && !two && !stale && !pending && !task.helperId;
const wanted = (view) => calm(view) && (view.recapped === key(view.task) || Date.now() - new Date(view.turns.at(-1).at).getTime() > AWAY);

const listWords = (task) => {
  const steps = count(task);
  if (!steps) return "";
  const left = steps.open + steps.stuck, all = steps.done + left;
  return left === 0 ? "the list of the AI is done" : `${left} of ${all} steps ${left === 1 ? "is" : "are"} left`;
};
const dayWord = (time) => (Date.now() - time < 2 * 86_400_000 && ["Today", "Yesterday"].find((word) => word === dayOf(time))) || day(time, { year: false });
const upper = (words) => `${words[0].toUpperCase()}${words.slice(1)}`;

export function stands(view) {
  if (!wanted(view)) return "";
  // A question of AMC is none of the person's.
  const { task, turns, touched, readOnly } = view, { at, you } = turns.findLast((turn) => turn.you !== MORE) ?? turns.at(-1), files = touched?.of === key(task) && !touched.failed ? touched : null;
  const steps = listWords(task), waits = waitingLine(task, view.decisions) || (task.handed && !task.handed.answered ? task.handed.kind === "plan" ? "has a plan for you" : "asks you something" : "");
  // A short chat stands on the screen as a whole. It gets the line when there is more to say than its words.
  if (view.recapped !== key(task) && turns.length < ENOUGH && !files?.count && !steps && !waits) return "";
  const changed = files && `${files.count === 0 ? "no file" : files.count === 1 ? "1 file" : `${files.count} files`} changed${files.other ? " (not counting commands and helpers)" : ""}`;
  return html`<div class="c-recap" role="status"><p>${dayWord(new Date(at).getTime())}, ${clock(at)}: you asked “<bdi>${firstWords(you ?? "")}</bdi>”. ${
    changed && html`${files.count > 0 ? html`<a class="link" href="${changesLink(task)}">${changed}</a>` : upper(changed)}${steps ? ", " : ". "}`}${steps && `${changed ? steps : upper(steps)}. `}${
    waits && `This chat ${waits}.`}</p>${!readOnly && !over(task) && btn("Ask the AI for more", { act: "recap", quiet: true })}</div>`;
}

/** Counts the changed files once for each state of a chat, when the line stands there. A failure leaves the files out. */
export async function countFiles(api) {
  const view = now(api.state), { task } = view;
  if (!wanted(view) || task.tools !== "workspace" || view.touched?.of === key(task)) return;
  const of = key(task), { me } = api;
  api.set({ touched: { of, count: 0, other: false, failed: true } });
  const found = await apiNativeRequest(`/api/v1/changes?${new URLSearchParams({ chat: task.taskId, ...(task.agentId && task.agentId !== "default" && { agentId: task.agentId }) })}`,
    { signal: AbortSignal.timeout(60_000) }).catch(() => null);
  const { state } = api;
  if (found && !state.signedOut && me === api.me && state.chat && key(state.chat.task) === of && state.touched?.of === of) api.draw({ touched: { of, count: found.files.length, other: found.otherSteps > 0 }, fresh: false });
}

export const acts = {
  recap: (_, __, api) => ask(api, MORE),
  stands: (_, __, api) => { const { task } = now(api.state); return api.draw({ recapped: key(task), fresh: false }); }
};
export const canRecap = (state) => calm(now(state));
