// "Go on when it is free again": the question that got no answer goes out once more, at the time that its AI company named.
// The open page waits, as it does when another AI takes over (takeOver.js). help.js presses "Try again" when the time has come.
import { html } from "../look/html.js";
import { btn } from "../look/kit.js";
import { companyOf, nameOf } from "./ais.js";
import { moment } from "./turns.js";

const LONGEST = 7 * 86_400_000; // a plan counts by the week at most
const SPARE = 2_000; // the clocks of two computers differ a little

let wait = null; // { taskId, revision, at, timer }: one question of this page
let tried = null; // { taskId, n }: the question that went out by itself

/** A time comes from the signed failure of this chat only. An account without money and a limit of AMC have none. Work in a
 *  folder goes on only when the person is there. */
const free = (task, { kind, returnsAt }) => task.tools !== "workspace" && ["plan", "fault"].includes(kind) && returnsAt > Date.now() && returnsAt < Date.now() + LONGEST;
const waits = (task) => wait !== null && wait.taskId === task.taskId && wait.revision === task.revision;

/** Starts the wait. `go` runs once, and gets what this page waited for. */
export function waitFor({ task, fail }, go) {
  if (!task || !fail || !free(task, fail)) return null;
  stopWaiting();
  const { taskId, revision } = task, at = fail.returnsAt;
  wait = { taskId, revision, at, timer: setTimeout(() => { wait = null; go({ taskId, revision }); }, at + SPARE - Date.now()) };
  return `${nameOf(fail.ai)} goes on ${moment(at)}. Leave this chat open until then.`;
}

export function stopWaiting() {
  clearTimeout(wait?.timer);
  wait = null;
}

export const wentOut = (taskId, n) => { tried = { taskId, n }; };

/** What stands at the end of the card, or "". In a chat that its person paused nothing goes out by itself. */
export function later({ task, fail, turns, readOnly }) {
  if (!task || task.helperId || task.pausedByPerson || !fail || fail.goes || readOnly) return "";
  if (waits(task)) return html`<p role="status">${nameOf(fail.ai)} goes on ${moment(wait.at)}. Leave this chat open until then.</p>
    <div class="actions">${btn("Do not wait", { act: "no-wait", quiet: true })}</div>`;
  const again = tried?.taskId === task.taskId && tried.n === turns.at(-1)?.n && ["plan", "fault"].includes(fail.kind)
    && html`<p>It is still not free. AMC does not try again by itself.</p>`;
  return html`${again}${free(task, fail) && html`${fail.next && html`<p>${companyOf(fail.ai)} is free again ${moment(fail.returnsAt)}.</p>`}
    <div class="actions">${btn("Go on when it is free again", { act: "wait", quiet: true })}</div>`}`;
}
