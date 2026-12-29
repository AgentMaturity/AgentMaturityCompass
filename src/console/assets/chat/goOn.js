// AMC sends the next message for the person, as often as the person allowed. Two things can say when that is done:
//   the list of the AI        "Go on by itself until this is done"
//   the checks of the folder  `/goal the tests pass`, or "Let the AI repair it until the checks pass" after a check that failed
// It lives in this page only: another chat, a reload or a closed page ends it. It never says yes to anything, and each message
// says in its own words, also in the record, that AMC sent it. What the AI says about a goal never counts.
import { apiGet } from "../api.js";
import { html } from "../look/html.js";
import { btn, line } from "../look/kit.js";
import { owner } from "../self/facts.js";
import { same } from "./ais.js";
import { ask, clean, refuse } from "./ask.js";
import { field, keepDraft, write } from "./bar.js";
import { runsBeside } from "./background.js";
import { everyLine } from "./every.js";
import { now } from "./flow.js";
import { menu } from "./menus.js";
import { listOf, stepsOf } from "./plan.js";
import { rawId } from "./server.js";
import { RESTS, setupProblem } from "./setup.js";
import { stopWords } from "./stopAt.js";
import { chatLocation } from "./taskAddress.js";
import { over } from "./turns.js";

const OFTEN = [3, 5, 10, 20], USUAL = 5;

/** How many steps are done, and how many can still be done; null when there is no list with steps. */
export function count(task) {
  const { steps } = stepsOf(listOf(task)?.text ?? ""), of = (...words) => steps.filter(({ mark }) => words.includes(mark[1])).length;
  return steps.length > 0 ? { done: of("Done"), open: of("Now", "Open"), stuck: of("Stuck") } : null;
}
const asked = ({ sent, chat }) => sent?.id ?? chat?.task.lastClientRequestId;
const rounds = (many) => many === 1 ? "1 round" : `${many} rounds`;

const TOUCHED = "the AI changed files that the checks use. Look at what changed";
const BESIDE = "a command still runs in the background, and AMC does not count checks beside it. Stop it first";
/** Why the checks gave no result, by what the record says (src/agent/turnVerification.ts). */
const NO_RESULT = {
  "check-approval-not-given": "a check did not get a yes", "check-timed-out": "a check took too long", "check-cancelled": "a check was stopped",
  "check-refused-before-run": "the rules here or the limit for today did not let a check run",
  "check-before-last-change": "a file changed after the checks ran",
  "background-work-running": BESIDE
};
/** Whether the last answer changed files that an owner lets AMC watch for the checks, such as tests. The record says it for every answer, whatever ended it. */
const touched = ({ completion: { reason, check } = {} }) => check?.testsChanged === true || reason === "checks-modified";
/** What the checks of the folder said after the last answer: "passed", "failed", or why there is no result. */
function checked(task) {
  const { completion: { status, reason, check } = {} } = task;
  if (touched(task)) return TOUCHED;
  // A command that passed can depend on files of the folder. AMC says so under the answer, and here it counts, as in the terminal.
  if (status === "checks-passed" || reason === "editable-check" || check?.status === "changed-and-checked-pass") return "passed";
  if (reason === "checks-failed" || check?.status === "changed-and-checked-fail") return "failed";
  if (reason === "day-limit") return "this workspace reached its limit for today, so the checks did not run";
  return check?.status === "no-changes" ? "the last answer changed no file, so no check ran" : NO_RESULT[check?.reason] ?? "no check ran to its end";
}

/** Whether AMC may send something for the person in this chat now. */
const free = ({ task, goOn, readOnly, stale, pending, ai }) =>
  task && ai && !goOn && !readOnly && !stale && !pending && !over(task) && !task.helperId && !(task.handed && !task.handed.answered) && same(ai, task);

/** Inside the open list: the way in. */
export const goOnOffer = (view) => free(view) && count(view.task)?.open > 0
  && html`<p>${btn("Go on by itself until this is done", { act: "list-on", icon: "retry" })}</p>`;
/** After an answer whose checks failed. */
const canRepair = (view) => free(view) && !view.busy && !view.fail && !view.waits && view.task.tools === "workspace" && checked(view.task) === "failed" && !everyLine(view);

/** Above the message box, also while the list is folded: how far it is, or why it stopped. */
export function goOnLine(view) {
  const { goOn, goOnEnd } = view, why = goOnEnd && goOnEnd.id === asked(view) && `${goOnEnd.why}${goOnEnd.still && view.busy ? STILL : ""}`;
  if (goOn) return html`<p class="c-note"><span>${goOn.goal !== undefined ? `AMC lets the AI work until the checks pass: round ${goOn.sent} of ${goOn.most}.`
    : goOn.sent === 0 ? `AMC goes on by itself after this answer, up to ${goOn.most} times.`
    : `AMC goes on by itself: ${goOn.sent} of ${goOn.most}.`}</span>${btn("Stop going on", { act: "list-off", quiet: true })}</p>`;
  const repair = canRepair(view);
  return (why || repair) && html`<p class="c-note" role="status"><span>${why || "The checks did not pass after this answer."}</span>${
    repair && btn("Let the AI repair it until the checks pass", { act: "goal-repair", icon: "retry" })}</p>`;
}

/** Stands behind the reason only as long as it is true. */
const STILL = " The answer that is being written goes on to its end.";
const stop = (api, why, still = false) => {
  const { state } = api;
  api.draw({ goOn: null, goOnEnd: { why, still, id: asked(state), goal: state.goOn?.goal } });
  api.say(`${why}${still ? STILL : ""}`);
};
/** The two ways in which AMC writes that a step got no yes (src/tools/toolPipeline.ts, src/agent/approvalGate.ts). */
const noYes = /^\[amc\] approval denied: |^\[amc:approval\] /;
const because = (why) => `AMC stopped going on, because ${why}.`;
const notYet = ({ goal, sent }) => `${goal ? "The goal is not reached" : "The checks did not pass"} after ${rounds(sent)}: `;

/** Why AMC does not send the next message, or "". `goal`: the checks measure it, and not the list. */
function halts(state, view, { id, sent, most, done, goal }) {
  const { task, fail } = view, end = task?.turnEndReason, has = count(task), byChecks = goal !== undefined;
  // Each answer is compared only with the files as it found them. So this ends the work at once, whatever ended the answer.
  if (byChecks && task && id === task.lastClientRequestId && touched(task)) return `${notYet({ goal, sent })}${TOUCHED}.`;
  if (!task || fail || state.pending || state.stale) return because("the last answer did not work out");
  if (task.pausedByPerson) return because("you paused this chat");
  if (end === "cancelled") return because("the answer was stopped");
  if (byChecks && task.stop) return `AMC stopped going on. ${stopWords(task.stop)}`;
  if (id !== task.lastClientRequestId) return because("another message came in");
  const result = byChecks && end === "complete" && checked(task);
  if (result === "passed") return `${goal ? "The goal is reached" : "The work is repaired"} after ${rounds(sent)}. The checks passed. Look at what changed before you rely on it.`;
  if (task.handed && !task.handed.answered) return because(task.handed.kind === "plan" ? "the AI has a plan for you" : "the AI asks you something");
  if (view.turns.at(-1)?.steps.some(({ output }) => noYes.test(output ?? ""))) return because("a step did not get a yes");
  if (end !== "complete" && end !== "max_steps") return because("the last answer did not work out");
  if (!same(state.ai, task)) return because("you chose another AI");
  if (byChecks) {
    if (end === "complete" && result !== "failed") return `${notYet({ goal, sent })}${result}.`;
    if (sent >= most) return `${notYet({ goal, sent })}all rounds are used.`;
  } else {
    if (!has) return because("there is no list to go by");
    if (has.open === 0) return has.stuck > 0 ? because("the steps that are left are stuck") : "AMC stopped going on: everything on the list is done.";
    if (sent > 0 && has.done <= done) return "AMC stopped going on: nothing on the list got done in the last answer.";
    if (sent >= most) return `AMC sent the ${most} messages that you allowed. ${has.open === 1 ? "1 step is" : `${has.open} steps are`} still open.`;
  }
  return setupProblem(state).replace(RESTS, "") && because("this chat needs a look from you"); // a chat that AMC let rest starts again for the message
}

async function next(api) {
  const { state } = api, run = state.goOn, view = now(state);
  if (!run || run.sending || view.busy || state.steering || state.changing) return;
  const why = halts(state, view, run);
  if (why) return stop(api, why);
  await send(api, run, true);
}

/** The words for the AI. What a check printed is text of a program, so it never stands in a message of the person: the AI got it as such. */
function wordsFor({ goal }, sent, task) {
  if (goal === undefined) return "Go on with your list.";
  if (sent === 1 && goal) return `Goal: ${goal}\n\nWork until this is true. AMC runs the checks of this folder after each answer that changed files, and the goal is reached when they pass.`;
  return task.turnEndReason === "max_steps" ? "Go on until the checks of this folder pass." : "The checks of this folder did not pass. Repair the work until they pass.";
}

async function send(api, run, byItself = false) {
  const task = api.state.chat?.task, sent = run.sent + 1, text = `${wordsFor(run, sent, task)} (AMC sent this for you, ${sent} of ${run.most}.)`;
  api.set({ goOn: { ...run, sent, text, done: count(task)?.done, sending: true } });
  // Such a command can change files between two answers, where no answer is compared, and beside it no check counts.
  const beside = run.goal !== undefined && await runsBeside(now(api.state)).catch(() => null);
  if (api.state.goOn?.text !== text) return false; // the person stopped it meanwhile
  const no = beside === null ? because("this page got no answer from AMC") : beside ? run.sent === 0 ? `AMC did not start, because ${BESIDE}.` : `${notYet(run)}${BESIDE}.`
    : now(api.state).busy && because("you wrote to the AI");
  if (no) { stop(api, no); return false; }
  const went = await ask(api, text, [], undefined, false, byItself);
  if (went === false && api.state.goOn?.text === text) stop(api, because("the message could not go out"));
  return went;
}

/** After every drawing. The next message goes out a moment later, so a waiting message of the person goes first. */
export function goOnWithList(api) {
  const { state } = api, run = state.goOn;
  if (!run) return;
  if (run.sending) { // the question has its number as soon as it stands in the chat
    // The first message of a new chat can end with the words for the whole chat (forThisChat.js).
    if (state.sent?.text.startsWith(run.text)) api.set({ goOn: { ...run, id: state.sent.id, sending: false } });
    return;
  }
  const view = now(state);
  if (state.steering || view.stopping) queueMicrotask(() => { if (api.state.goOn) stop(api, because(view.stopping ? "you pressed Stop" : "you wrote to the AI")); });
  else if (!view.busy) queueMicrotask(() => { void next(api); });
}

/* ---- a goal ---- */

export const isGoal = (text) => /^\/goal(?:\s|$)/.test(text.trim());
const NO_GOAL = "No goal yet. Type /goal and what should be true at the end.";

/** Why no goal can begin in this chat, or "". A program of its own, a chat without a folder and one that only reads have no check to go by. */
function noGoal(view) {
  const { ai, task, folder, files, busy, goOn, way, setup } = view;
  if (ai?.helperId) return "This works with an AI that AMC asks itself, not with a program.";
  if (!folder) return task ? "A goal needs a chat that works in a folder, because the checks of the folder say when it is reached. Start a new chat for it."
    : "A goal needs a folder, because the checks of the folder say when it is reached. Choose “A folder” under “What it may use”.";
  if (way === "plan" || way === "read" || (setup?.asking ?? task?.asking) === "plan") return "The AI changes nothing in this chat now. Choose “Ask as usual” as the way of working, then give the goal again.";
  if (files.length) return "A goal is only words. Take the file out first.";
  if (task?.handed && !task.handed.answered) return "The AI waits for your answer. Answer it first, then give the goal.";
  if (everyLine(view)) return "A question comes again and again in this chat. Press “Stop asking” first.";
  return busy || goOn ? "Wait until this answer is complete." : "";
}

/** The checks that measure it, and what stands in their way. Without the right to read the rules nothing is said here, and the end says it. */
async function checksHere({ task, settings, setup, folderCopy }) {
  const tools = task ? task.toolNames : settings?.toolNames ?? setup?.toolNames;
  if (folderCopy || tools && !tools.includes("bash")) return { problem: "A check is a command, and this chat works without commands. Start a new chat that may run them." };
  if (task?.validationSelection) return { names: task.validationSelection.checkIds };
  const here = await apiGet("/api/v1/policy/ai-rules").then(({ data }) => data?.checks, () => null);
  if (!here) return { names: [] };
  const { checks, refusal, watch, tells } = here, closed = checks.find(({ allowed }) => !allowed);
  const problem = refusal || closed && `The rules here do not allow the check ${closed.title}, so AMC cannot run it.` || checks.length === 0 && "No check is on the list of this folder yet." || !tells && "The check here only tidies the files, so it cannot say when a goal is reached.";
  return { names: checks.map(({ title }) => title), problem, unwatched: watch.length === 0 };
}

const needsCheck = (problem, me, rules) => html`<h2 tabindex="-1">A goal needs a check</h2>
  <p>A check is a command, for example npm test. AMC runs it after each answer that changed files. When it passes, the goal is reached.</p>
  <p>${problem}${!owner(me) && " An owner can change that."}</p>
  <div class="actions">${btn(owner(me) ? "Find checks for this project" : "See the checks", { to: rules, go: true })}${btn("Not now", { act: "amc-shut" })}</div>`;

/** Before anything goes out: what measures the goal, what ends it, and how many rounds at most. One press starts it.
 *  `unwatched`: no owner named files that AMC compares for the checks, so `touched` says nothing here. */
const howMany = (names, goal, task, unwatched, me, rules) => html`<h2 tabindex="-1">Work until the checks pass</h2>
  ${goal && html`<p><strong>${goal.length > 200 ? `${goal.slice(0, 200)}…` : goal}</strong></p>`}
  ${task && touched(task) && html`<p>In the last answer, the AI changed files that the checks use. AMC takes them as they are now, so look at them before you start.</p>`}
  <p>After each answer that changed files, AMC runs the checks of this folder${names.length > 0 && html`: ${names.join(", ")}`}. ${goal ? "The goal is reached" : "The work is done"} when they pass. What the AI says about it does not count.</p>
  ${unwatched && html`<p>An AI can make a check pass by changing the test. AMC does not watch for that in this folder yet.${owner(me) && html` <a class="link" href="${rules}">Let AMC watch the test files</a>`}</p>`}
  <p>Each round costs a question to the AI, and your limits for a chat hold over all rounds. What needs your yes still needs it. It stops when an answer changes no file and when the AI needs you. Keep this page open.</p>
  <p id="c-rounds">How many rounds at most?</p>
  <div class="actions" role="group" aria-labelledby="c-rounds">${OFTEN.map((many) => btn(`${many} rounds`, { act: "goal-start", val: JSON.stringify([many, goal]), go: many === USUAL }))}${btn("Not now", { act: "amc-shut", quiet: true })}</div>`;

/** Opens the box, or says what is missing first. `goal`: the words of the person, or "" after a check that failed. */
async function offerGoal(api, goal) {
  const { open } = api.state, view = now(api.state), { names, problem, unwatched } = await checksHere(view);
  const rules = `./ai-rules${chatLocation(rawId(open))}#checks`; // that page leads back to this chat, where the goal still stands in the field
  if (api.state.open === open) api.show(problem ? needsCheck(problem, api.me, rules) : howMany(names, goal, view.task, unwatched, api.me, rules), { label: problem ? "A goal needs a check" : "Work until the checks pass", look: "ask" });
}

const goalIn = (typed) => clean(typed).replace(/^\/goal/, "").trim();
const empty = (api) => { write(""); keepDraft(api.state.open, ""); api.set({ typed: "" }); };

/** What the person typed after /goal: it begins, shows or ends one. */
export async function goal(api, typed) {
  const { goOn, goOnEnd, ai } = api.state, words = goalIn(typed);
  if (/^(?:off|stop)$/i.test(words)) {
    empty(api);
    return goOn ? goOnActs["list-off"](undefined, undefined, api) : api.toast("No goal runs in this chat.");
  }
  if (!words) return refuse(api, goOn?.goal !== undefined ? `AMC works on it: round ${goOn.sent} of ${goOn.most}. “Stop going on” ends it.` : goOnEnd?.goal !== undefined ? goOnEnd.why : NO_GOAL);
  if (words === "again" && !goOnEnd?.goal) return refuse(api, "There is no goal to start again. Type /goal and what should be true at the end.");
  if (!ai) return refuse(api, "Choose an AI first.");
  const why = noGoal(now(api.state));
  return why ? refuse(api, why) : offerGoal(api, words === "again" ? goOnEnd.goal : words);
}

/** Starts it. When nothing goes out, the words stand in the field again. */
async function begin(api, many, goal) {
  const { state } = api, view = now(state), typed = field()?.value ?? "";
  api.shut();
  if (state.goOn || !OFTEN.includes(many) || (goal ? noGoal(view) : !canRepair(view))) return;
  if (goal) empty(api);
  api.set({ goOnEnd: null });
  if (await send(api, { most: many, sent: 0, goal }) === false && goal && !field()?.value) { write(typed); keepDraft(api.state.open, typed); }
}

export const goOnActs = {
  /** From the list behind "/". */
  goal(_, __, api) {
    const why = noGoal(now(api.state));
    if (why) return refuse(api, why);
    const words = "/goal the checks pass"; // an example, and the first letter of the person takes its place
    write(words); api.set({ typed: words }); keepDraft(api.state.open, words); field()?.focus(); field()?.setSelectionRange("/goal ".length, words.length);
    return undefined;
  },
  "goal-start": (chosen, _, api) => begin(api, ...JSON.parse(chosen)),
  "goal-repair": (_, __, api) => offerGoal(api, ""),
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
  "list-off": (_, __, api) => stop(api, "AMC stopped going on.", now(api.state).busy)
};
