// "Go on by itself until this is done": after an answer AMC sends "Go on with your list" for the person, as often as the
// person allowed. It lives in this page only: another chat, a reload or a closed page ends it. It never says yes to anything,
// and each message says in its own words, also in the record, that AMC sent it.
import { html } from "../look/html.js";
import { btn, line } from "../look/kit.js";
import { same } from "./ais.js";
import { ask } from "./ask.js";
import { now } from "./flow.js";
import { menu } from "./menus.js";
import { listOf, stepsOf } from "./plan.js";
import { RESTS, setupProblem } from "./setup.js";
import { over } from "./turns.js";

const OFTEN = [3, 5, 10, 20];

/** How many steps are done, and how many can still be done; null when there is no list with steps. */
export function count(task) {
  const { steps } = stepsOf(listOf(task)?.text ?? ""), of = (...words) => steps.filter(({ mark }) => words.includes(mark[1])).length;
  return steps.length > 0 ? { done: of("Done"), open: of("Now", "Open"), stuck: of("Stuck") } : null;
}
const asked = ({ sent, chat }) => sent?.id ?? chat?.task.lastClientRequestId;

/** Inside the open list: the way in. */
export function goOnOffer(view) {
  const { task, goOn, readOnly, stale, pending, ai } = view;
  return task && ai && !goOn && !readOnly && !stale && !pending && !over(task) && !task.helperId && !(task.handed && !task.handed.answered) && same(ai, task) && count(task)?.open > 0
    && html`<p>${btn("Go on by itself until this is done", { act: "list-on", icon: "retry" })}</p>`;
}

/** Above the message box, also while the list is folded: how far it is, or why it stopped. */
export function goOnLine(view) {
  const { goOn, goOnEnd } = view;
  if (goOn) return html`<p class="c-note"><span>${goOn.sent === 0 ? `AMC goes on by itself after this answer, up to ${goOn.most} times.`
    : `AMC goes on by itself: ${goOn.sent} of ${goOn.most}.`}</span>${btn("Stop going on", { act: "list-off", quiet: true })}</p>`;
  return goOnEnd && goOnEnd.id === asked(view) && html`<p class="c-note" role="status"><span>${goOnEnd.why}</span></p>`;
}

const stop = (api, why) => {
  api.draw({ goOn: null, goOnEnd: { why, id: asked(api.state) } });
  api.say(why);
};
/** The two ways in which AMC writes that a step got no yes (src/tools/toolPipeline.ts, src/agent/approvalGate.ts). */
const noYes = /^\[amc\] approval denied: |^\[amc:approval\] /;
const because = (why) => `AMC stopped going on, because ${why}.`;

/** Why AMC does not send the next message, or "". */
function halts(state, view, { id, sent, most, done }) {
  const { task, fail } = view, end = task?.turnEndReason, has = count(task);
  if (!task || fail || state.pending || state.stale) return because("the last answer did not work out");
  if (task.pausedByPerson) return because("you paused this chat");
  if (end === "cancelled") return because("the answer was stopped");
  if (id !== task.lastClientRequestId) return because("another message came in");
  if (task.handed && !task.handed.answered) return because(task.handed.kind === "plan" ? "the AI has a plan for you" : "the AI asks you something");
  if (view.turns.at(-1)?.steps.some(({ output }) => noYes.test(output ?? ""))) return because("a step did not get a yes");
  if (end !== "complete" && end !== "max_steps") return because("the last answer did not work out");
  if (!same(state.ai, task)) return because("you chose another AI");
  if (!has) return because("there is no list to go by");
  if (has.open === 0) return has.stuck > 0 ? because("the steps that are left are stuck") : "AMC stopped going on: everything on the list is done.";
  if (sent > 0 && has.done <= done) return "AMC stopped going on: nothing on the list got done in the last answer.";
  if (sent >= most) return `AMC sent the ${most} messages that you allowed. ${has.open === 1 ? "1 step is" : `${has.open} steps are`} still open.`;
  return setupProblem(state).replace(RESTS, "") && because("this chat needs a look from you"); // a chat that AMC let rest starts again for the message
}

async function next(api) {
  const { state } = api, run = state.goOn, view = now(state);
  if (!run || run.sending || view.busy || state.steering || state.changing) return;
  const why = halts(state, view, run);
  if (why) return stop(api, why);
  await send(api, run, true);
}

async function send(api, run, byItself = false) {
  const sent = run.sent + 1, text = `Go on with your list. (AMC sent this for you, ${sent} of ${run.most}.)`;
  api.set({ goOn: { ...run, sent, text, done: count(api.state.chat.task).done, sending: true } });
  if (await ask(api, text, [], undefined, false, byItself) === false && api.state.goOn?.text === text) stop(api, because("the message could not go out"));
}

/** After every drawing. The next message goes out a moment later, so a waiting message of the person goes first. */
export function goOnWithList(api) {
  const { state } = api, run = state.goOn;
  if (!run) return;
  if (run.sending) { // the question has its number as soon as it stands in the chat
    if (state.sent?.text === run.text) api.set({ goOn: { ...run, id: state.sent.id, sending: false } });
    return;
  }
  const view = now(state);
  if (state.steering || view.stopping) queueMicrotask(() => { if (api.state.goOn) stop(api, because(view.stopping ? "you pressed Stop" : "you wrote to the AI")); });
  else if (!view.busy) queueMicrotask(() => { void next(api); });
}

export const goOnActs = {
  "list-on": (_, button, api) => menu(api, button, "How many more answers?", html`${OFTEN.map((many) => line("retry", `Up to ${many}`, { act: "list-on-start", val: many }))}
    <p>Each time costs a question to the AI. AMC sends “Go on with your list” for you, and the chat says so.</p>
    <p>It stops when the list is done, when nothing gets done, and when the AI needs you. Keep this page open.</p>`, "c-ways"),
  "list-on-start"(many, _, api) {
    const { state } = api, view = now(state), most = Number(many);
    api.shut();
    if (state.goOn || !OFTEN.includes(most) || !goOnOffer(view)) return undefined;
    const run = { most, sent: 0, done: 0, id: asked(state) };
    if (view.busy) return api.draw({ goOn: run, goOnEnd: null });
    api.set({ goOnEnd: null });
    return void send(api, run);
  },
  "list-off": (_, __, api) => stop(api, "AMC stopped going on. The answer that is being written goes on to its end.")
};
