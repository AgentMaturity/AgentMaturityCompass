import { agentBrief, agentName } from "./taskAddress.js";
import { webAnswer } from "./sources.js";
import { keepFromChat } from "../skillForm.js";
import { canKeep } from "./keptQuestions.js";
import { isPrivate } from "./private.js";
import { requests, waitingLine } from "./requests.js";
import { isReport, reportText, studyPlan, studyQuestion } from "./study.js";
import { GO_ON } from "./studyWords.js";
import { backgroundPlace } from "./background.js";
import { helpers, noHelper } from "./helpers.js";
import { thinking, work } from "./workSeen.js";
import { outsidePaths } from "./workFacts.js";
import { checks, whatChanged } from "./workView.js";
import { reviewWorking } from "../self/parts.js";
// The conversation: the questions, the answers, and what stands under an answer.
import { agentUrl } from "../home/facts.js";
import { html } from "../look/html.js";
import { ico, needle } from "../look/icons.js";
import { btn } from "../look/kit.js";
import { keepWrap, words } from "../look/words.js";
import { lastWords } from "./aloud.js";
import { answeredBy, endLine } from "./aiFacts.js";
import { companyOf, known, madeUp, modelOf, nameOf, onThisComputer, PDF } from "./ais.js";
import { beginning } from "./earlier.js";
import { shortened } from "./memory.js";
import { canShorten, takesPlace } from "./shorten.js";
import { longLine, nearLine } from "./near.js";
import { stopLine, stopWords } from "./stopAt.js";
import { failCard } from "./fails.js";
import { folderNote } from "./folderNote.js";
import { agentCard, rememberCard } from "./remember.js";
import { webLine } from "./web.js";
import { later } from "./later.js";
import { ownPicture } from "./pictures.js";
import { tookOver } from "./takeOver.js";
import { canChange, clock, costOf, over, sentHelpers, tookWords } from "./turns.js";
import { waitWords } from "./waits.js";
import { canCopy } from "./whole.js";

/** What a press on a button under the last answer asks for. The words stand in the chat, so nothing happens in secret. */
export const WISHES = {
  shorter: "Make it shorter.", simpler: "Say it in simpler words.", steps: "Give me the steps.", again: "Try again."
};
const WISH_LABELS = { shorter: "Shorter", simpler: "Simpler", steps: "As steps" };
export { GO_ON };
/** What AMC knew about the person, in the order of its kinds. */
const KINDS = {
  name: "your name", work: "your work", answers: "how you like answers", language: "your language", tools: "which AI for what", text: "your text for every AI",
  way: "your own way of answering"
};

/** What a chosen way of answering asked for (src/prompt/answerStyles.ts). */
export const WAYS = {
  short: "short answers", thorough: "thorough answers", explains: "answers that explain", teaches: "answers that teach you", formal: "formal answers", asks: "answers that ask back"
};

/** The page Evidence, at the record of this answer. */
export const recordOf = ({ record }, agent = "default") => `./evidence?agent=${encodeURIComponent(agent)}${record ? `&record=${encodeURIComponent(record)}` : ""}`;

/** Reading 100 long answers takes a fifth of a second. Each is read once, and the page is drawn often. */
const drawn = new Map();
export function asWords(text) {
  if (drawn.size > 300) drawn.clear();
  if (!drawn.has(text)) drawn.set(text, words(text, { draws: true }));
  return drawn.get(text);
}
/** A tick at "Wrap" stays at the next drawing. */
export const keepTick = (box) => { keepWrap(box); drawn.clear(); };

export const answerText = turn => isReport(turn.you) ? reportText(turn) : turn.web ? webAnswer(turn, asWords) : asWords(turn.say);

const size = (bytes) => (bytes < 1024 * 1024 ? `${Math.ceil(bytes / 1024)} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`);

/** A long question shows its beginning, so that its answer stands in the window. `id`: a new drawing leaves it open. */
const LINES = 12, LETTERS = 1200, FIRST_LINES = 6, FIRST_LETTERS = 500;
const isLong = (you) => you.length > LETTERS || you.split("\n", LINES + 1).length > LINES;
const folded = (you, id) => html`<span class="sr">You wrote: </span><details class="c-long" id="${id}"><summary><span class="c-begin">${
  you.split("\n").slice(0, FIRST_LINES).join("\n").slice(0, FIRST_LETTERS)}…</span><b class="c-open-it">Show all of it</b><b class="c-fold-it">Show less</b></summary><p>${you}</p></details>`;

/** The first task of an agent in Setup, whole, as src/a4/stages/assemble.ts writes it from the plan. It is not a message of the person. */
const OF_SETUP = /^You are .+, an agent being assembled in AMC\.\nShow, step by step, how you would do each of these, using only the tools you are given:(\n- .*)*$/;
const ofSetup = (you, index) => index === 0 && OF_SETUP.test(you);
const question = ({ you, files, pictures, helperId }, index, now, asked = !helperId && (studyQuestion(you, `c-asked-${now.task?.taskId ?? "new"}-${index}`) || ofSetup(you, index) && html`<p>${you}</p>`)) => html`<div class="c-you native-task-event-user">${
  asked || (!helperId && isLong(you) ? folded(you, `c-you-${now.task?.taskId ?? "new"}-${index}`) : html`<p><span class="sr">You wrote: </span>${helperId ? html`<bdi>${you}</bdi>` : you}</p>`)}${
  files.length + pictures.length > 0 && html`<ul class="c-files">${files.map((name) => html`<li>${ico("file", 18)}${name}</li>`)}${
    pictures.map(({ byteLength, type, mimeType, sha256, own = sha256 }) => html`<li>${mimeType === PDF ? ico("file", 18) : ownPicture(own)}${type === "audio" ? "Audio" : mimeType === PDF ? "A PDF" : "A picture"}, ${size(byteLength)}
      ${sha256 && html`<details class="pro"><summary>Recorded original</summary>${mimeType} · ${byteLength} bytes
        <code>${sha256}</code> AMC supplied this fingerprint. This page did not check the bytes.</details>`}</li>`)}</ul>`}</div>${
  !asked && under(you, index, now)}`;

/** The quiet buttons under an own question. */
function under(you, index, now) {
  const change = canChange(now, index), later = index === now.turns.length - 1 && !now.busy && atSetTimes(now, now.turns[index]), keep = you && !now.turns[index].lost && !now.readOnly && !now.task?.helperId && !isPrivate(now) && canKeep();
  return (change || keep || later) && html`<div class="c-change">${change && html`<button type="button" class="c-act" data-act="change-question" data-val="${index}" aria-label="Change question ${index + 1}">${ico("edit", 18)}<span>Change</span></button>`}${
    keep && html`<button type="button" class="c-act" data-act="keep-question" data-val="${index}" aria-label="Keep question ${index + 1}">${ico("save", 18)}<span>Keep</span></button>`}${later}</div>`;
}

/** Under an answer: what to do with it on the left; who, when and what it cost on the right. */
export function buildLink({ canBuild, task, fail }, turn, last) {
  if (!canBuild || !turn?.say || !turn.n || !task || task.helperId || task.terminal || task.trial || task.queue || isPrivate({ task }) || madeUp(task)
    || madeUp(turn) || (last && (fail || task.failure || task.state === "failed" || task.turnEndReason !== "complete"))) return "";
  return agentBrief(task.taskId, task.agentId);
}

function foot(turn, index, view, last) {
  const { task, turns, programs, can, fail } = view;
  const offer = view.offered === turn.n && buildLink(view, turn, last);
  const complete = !last || (!fail && task.state !== "failed" && !task.failure &&
    (task.helperId ? task.state === "ready" : task.turnEndReason === "complete"));
  const keep = can?.owner && complete && !task.terminal && !task.queue && !task.trial && !isPrivate(view) && !madeUp(task) && !madeUp(turn)
    && Number.isSafeInteger(turn.n) && turn.n > 0;
  const { at } = turn, cost = !task.helperId && costOf(turn, task, turns.length), n = index + 1;
  return html`<div class="c-foot"><div class="c-do">${!view.readOnly && last && !over(task) && Object.entries(WISH_LABELS).map(([wish, label]) =>
    html`<button type="button" class="c-act" data-act="wish" data-val="${wish}">${label}</button>`)}
    <button type="button" class="c-act" data-act="copy" data-val="${index}" aria-label="Copy answer ${n}">${
    ico("copy", 18)}<span>Copy</span></button>
    ${keep && html`<a class="c-act" href="${keepFromChat(task.taskId, turn.n, task.agentId)}">${ico("edit", 18)}Keep this as a skill</a>`}
    <button type="button" class="c-act" data-act="more" data-val="${index}" aria-label="More for answer ${n}">${
    ico("more", 18)}<span>More</span></button></div>
    <p class="c-meta"><span>${modelOf(known(turn))}</span>${at && html`<span>${clock(at)}</span>`}${typeof turn.took === "number" && html`<span class="c-took" title="From your question to the end, with the time that AMC waited for you.">${tookWords(turn.took)}</span>`}${
      cost && html`<span class="c-cost">${cost}${sentHelpers(turn) && " without its helpers"}</span>`}${
      (task.helperId ? turn.record : task.history?.status === "authenticated") && html`<a href="${recordOf(turn, task.agentId)}">${ico("evidence", 16)}Recorded</a>`}</p></div>
    ${offer && html`<button type="button" class="c-act" data-act="agent-make" data-val="${index}">${ico("agents", 18)}Let an agent do this</button>`}
    <p class="c-pro mono pro">${turn.helperId || turn.provider}${turn.model && ` · ${turn.model}`} · chat ${task.taskId.replace(/^program:/, "").slice(0, 12)}</p>
    ${turn.answered !== undefined && html`<p class="c-pro pro">${answeredBy(turn)}</p>`}
    ${task.helperId && html`<p class="c-note">${programs?.words?.answer || "AMC recorded the question and the answer."}</p>`}`;
}

/** Why an answer is shorter than it could be, and the press that gets the rest. AMC does not say who stopped an answer, so
 *  the page says "you" only when the person did it here. halted: the number of that question. */
function cut({ turnEndReason, lastClientRequestId }, began, halted) {
  if (turnEndReason === "cancelled") {
    const who = halted === lastClientRequestId ? "You stopped it" : "It was stopped";
    return began ? [`${who} here.`, "Go on"] : [`${who} before an answer came.`, "Ask again"];
  }
  if (turnEndReason === "max_tokens") return ["The answer reached its limit.", "Go on"];
  return turnEndReason === "max_steps" ? ["It reached the number of steps that it may take.", "Go on"] : null;
}

const usedLine = (lines, way) => (lines.length > 0 || way) && html`<button type="button" class="c-used" data-act="used">${
  ico("memory", 16)}<span>Used: ${
  Object.keys(KINDS).filter((kind) => lines.some((one) => one.kind === kind)).map((kind) => KINDS[kind]).concat(way || []).join(", ")}</span></button>`;

/** One question after a wish, when AMC noticed that it is always the same one. It shows the very words that AMC would keep. */
const everyTime = (ask) => ask && html`<div class="c-every"><span>${ico("memory", 20)}
  <span><strong>Every time?</strong> “${ask.text}”</span></span>${
  btn("Yes, remember it", { act: "yes" })}${btn("No", { act: "no", quiet: true })}</div>`;

/** Once, after a long answer that came while the person was away (look/notices.js). */
const shallTell = html`<div class="c-every"><span>${ico("chat", 20)}<span>Shall AMC tell you when an answer is ready?</span></span>${
  btn("Tell me", { act: "amc-notices" })}${btn("No", { act: "amc-notices-no", quiet: true })}</div>`;

const madeUpNote = (ai) => madeUp(ai) && html`<span class="c-made-up">Made-up data. No AI ran.</span>`;

const restOf = ({ task }, index) => `c-unseen-${task?.taskId ?? "new"}-${index}`;

/** The answer that is being written. Its words come into #c-live piece by piece (live.js), without drawing the page. */
function writingNow(turn, index, view) {
  const { writer: ai, task, stopping } = view;
  const step = turn.steps.at(-1);
  const searching = task?.tools === "web" && step?.status === "in_progress" && step.text === "web_search";
  const fixed = stopping ? "is stopping" : waitingLine(task, view.decisions, view.stale) ||
    (searching ? "Searching the web" : view.waits && view.sent.newWay && !view.sent.there && `is getting ready to ${{ plan: "plan", read: "read" }[view.sent.way] ?? "work"}`);
  // Until the first reading of the chat nobody knows more than that the question is on its way.
  const other = task && (ai.helperId || task.queue || turn.steps.length > 0) ? "is writing" : "is getting ready", state = fixed || waitWords(task) || other;
  const note = (icon, text, id) => html`<p class="c-note"${id && html` id="${id}" hidden`}>${ico(icon, 18)}<span>${text}</span></p>`;
  return html`<div class="c-say"><p class="c-who"><span class="c-needle">${needle(22)}</span><strong>${nameOf(ai)}</strong><span${
    !fixed && html` id="c-wait" data-other="${other}"`}>${state}</span>${madeUpNote(ai)}</p>${work(turn.steps, restOf(view, index), false, task)}${helpers(view, turn)}${backgroundPlace(view)}<div class="words c-text${ai.helperId && " c-plain"}" id="c-live"></div>
    ${note("chat", "AMC shows the answer when it is complete.", "c-complete")}
    ${note("lock", "AMC shows the rest when the answer is complete. This part may hold a password.", "c-held")}
    ${note("retry", "AMC does not answer right now. This page asks again by itself.", "c-lost")}
    ${requests(view)}</div>`;
}

function earlierRefusal({ can, task }, steps) {
  return can?.earlierPaths === true && task.tools === "workspace" && !task.folderCopy && task.toolsDigest === can.scope.digest
    && steps.some(outsidePaths) && html`<p class="c-reach">The earlier rules keep this file out of reach. ${reviewWorking(can.owner, task.agentId)}</p>`;
}

function answer(turn, index, now, last) {
  const { task, used, ask, fresh, fail, halted } = now, ai = turn.provider ? known(turn) : now.writer;
  const plan = !(last && fail) && studyPlan(now, turn);
  const began = Boolean(turn.say) || turn.steps.length > 0; // steps without words are work too: "Go on" must not ask the question again
  const ended = !task.trial && !task.queue && last && !fail, end = ended && !task.stop && cut(task, began, halted);
  const why = end ? end[0] : ended && task.stop ? stopWords(task.stop) : "";
  // What is read aloud when it is new: the answer, and not the buttons below it. aloud.js knows what the person chose.
  const told = last && fresh ? lastWords(`${task.taskId}/${task.revision}`, turn.say, { name: nameOf(ai), plain: Boolean(task.helperId), end: why, failed: Boolean(fail) }) : null;
  return html`<div class="c-say"><div${last && fresh && html` data-result`}${told !== null && html` data-say="${told}"`}><p class="c-who"><strong>${nameOf(ai)}</strong>${
    madeUpNote(ai)}</p>${thinking(turn, ai)}${work(turn.steps, restOf(now, index), true, task, last && !now.readOnly && !task.queue && !task.helperId && !over(task))}${earlierRefusal(now, turn.steps)}${last && helpers(now, turn)}${last && backgroundPlace(now)}${whatChanged(turn, task)}${plan || turn.say && (task.helperId ? html`<div class="words c-text c-plain"><bdi>${turn.say}</bdi></div>` : html`<div class="words c-text">${answerText(turn)}</div>`)}
    ${end && html`<p class="c-cut">${ico("stopped", 18)}<span>${end[0]}</span>${!now.readOnly && btn(end[1], { act: end[1] === "Go on" ? "go-on" : "again" })}</p>`}${ended && task.stop && stopLine(task, began, now.readOnly)}</div>
    ${last && task.leftOut > 0 && html`<p class="c-note">${ico("alert", 18)}<span>${
      nameOf(ai)} has room for a short chat only. It did not get the first ${
      task.leftOut === 1 ? "message" : `${task.leftOut} messages`}.</span></p>`}
    ${last && task.rulesOut && html`<p class="c-note">${ico("alert", 18)}<span>This chat works without the rules of ${agentName(task.agentId, now.agents) || "its agent"}, because AMC cannot read them.
      <a href="${agentUrl(task.agentId)}">Look at the agent</a></span></p>`}
    ${longLine(task, turn)}${last && nearLine(now.near)}${last && webLine(now, turn)}${last && noHelper(now, turn)}${last && endLine(now)}${last && usedLine(used, WAYS[task.settings?.["chat.style"]])}${turn.say && !plan && foot(turn, index, now, last)}${index === 0 && folderNote(now)}${last && everyTime(ask)}${takesPlace(turn, last, now)}${last && now.telling && now.telling === task.taskId && shallTell}</div>`;
}

const paper = (name, cost, inside, below) => html`<li><article class="paper c-paper" aria-label="The answer of ${name}">
  <p class="c-from"><strong>${name}</strong><span>${cost}</span></p>${inside}</article>${below}</li>`;
const takes = (ai, which, level) => btn(level ? `Take the answer with “${level}”` : `Take ${nameOf(ai)}'s answer`, { act: "take-one", val: which });

/** The same question to two AIs, or to one AI at two levels of thinking (two.js). Each answer is a paper of its own, and the person takes one. */
function pair(turn, { task, turns, two: { ai, busy, say, fail, cost, levels: [low, high] = [] } }) {
  const named = (one, level) => level ? `${nameOf(one)}, ${level}` : nameOf(one), first = known(turn), only = !busy && !say; // the second AI gave no answer
  const one = html`<div class="words c-text">${answerText(turn)}</div>`;
  const two = html`<div class="words c-text"${busy && html` id="c-other"`}>${say ? asWords(say) : html`<p>${fail}</p>`}</div>`;
  const head = only ? html`<strong>${named(ai, high)} gave no answer</strong>`
    : html`<strong>Two answers</strong><span>${busy ? `${named(ai, high)} is writing` : "Take the one you like"}</span>`;
  const back = btn(`Go on with ${nameOf(first)}`, { act: "take-one", val: "first" });
  return html`<div class="c-say"><p class="c-who">${head}</p><ul class="c-two">${
    paper(named(first, low), costOf(turn, task, turns.length), one, !only && takes(first, "first", low))}${
    paper(named(ai, high), cost, html`${two}<p class="c-note" id="c-other-complete" hidden>AMC shows the answer when it is complete.</p>`, only ? back : say && takes(ai, "other", high))}</ul></div>`;
}

const mark = (text) => html`<li class="c-mark"><span>${text}</span></li>`;
/** A copy that has only the words says for good where the steps are. */
const wordsCame = ({ task }) => task?.stepsStayed && mark(html`This chat began with the questions and the finished answers of another one. The steps stayed there. ${
  btn("Open the old chat", { act: "open", val: task.forkedFrom, quiet: true })}`);

/** Another AI took over between two answers. It is said where it happened, also after a week. */
function change(turns, index) {
  const before = turns.slice(0, index).findLast(({ provider }) => provider), now = turns[index];
  if (!before || !now.provider || (before.provider === now.provider && (!now.model || before.model === now.model))) return "";
  const ai = known(now);
  return mark(`From here ${nameOf(ai)} answers. ${
    onThisComputer(ai) ? `It got the chat from ${nameOf(known(before))}.` : `${companyOf(ai)} got the chat up to this point.`}`);
}

/** Under the last question: the page Schedules takes its words from this chat, so the address names the chat and never the words. */
const atSetTimes = ({ can, task, readOnly }, { n, you, files, pictures }) => can?.owner && !readOnly && you && Number.isSafeInteger(n) && files.length + pictures.length === 0
  && ["none", "workspace"].includes(task?.tools) && !isPrivate({ task }) && !task.helperId && !task.trial && !task.queue && !madeUp(task)
  && html`<a class="c-act c-later" href="./schedules?${new URLSearchParams({ new: "1", chat: task.taskId, turn: String(n), agent: task.agentId })}">${ico("retry", 18)}Ask this at a set time</a>`;

function turnOf(turn, index, now) {
  const last = index === now.turns.length - 1, waits = last && now.busy;
  const by = tookOver(now.task, turn, index);
  const said = turn.say || turn.steps.length > 0 || (last && now.task && (now.task.stop || cut(now.task, turn.say)));
  return html`${!by && change(now.turns, index)}<li class="c-turn${last && " is-last"}${waits && " is-busy"}">${question(turn, index, now)}${last && rememberCard(now, turn)}${by && html`<p class="c-note">${ico("retry", 18)}<span>${by}</span></p>`}${!by && now.task?.wentByItself?.includes(turn.n) && html`<p class="c-note">${ico("send", 18)}<span>This message went out by itself.</span></p>`}${ofSetup(turn.you, index) && html`<p class="c-note">${ico("agents", 18)}<span>AMC wrote this message from the plan, as the test in Setup.</span></p>`}${shortened(now.task, turn)}${
    waits ? writingNow(turn, index, now) : last && now.two ? pair(turn, now) : said ? answer(turn, index, now, last)
      : html`${!turn.notices?.length && !(last && now.fail) && html`<p class="c-cut">No answer came.</p>`}${now.task && longLine(now.task, turn)}`}${
    turn.notices?.map(text => html`<p class="c-note" role="status">${ico("alert", 18)}<span>${text}</span></p>`)}${
    last && now.task?.helperId && now.task.state === "stopped" && html`<p class="c-cut">This chat stopped. ${
      btn("Go on with Codex", { act: "resume-helper" })}</p>`}${
    last && now.task?.helperId && now.task.state === "closed" && html`<p class="c-cut">This chat is closed. ${
      btn("Start a new chat", { act: "new-helper" })}</p>`}${
    last && !waits && said && agentCard(turn, index)}${last && !waits && requests(now)}${last && !waits && checks(now.task)}${last && now.fail && failCard({ ...now.fail, copyingRules: now.copyingRules, short: canShorten(now, now.task), copy: canCopy(now) && now.task.taskId }, later(now))}${last && now.card}</li>`;
}

/**
 * The whole conversation.
 * @param {object} now what flow.js makes of the state, and `card`, what waits for the person under the last answer: { turns, task, writer, busy, stopping, fail, used, ask, fresh, next, … }
 */
export const talk = (now) => html`<ol class="c-turns" id="nativeTaskTranscript">${
  beginning(now)}${!now.next && wordsCame(now)}${
  now.turns.map((turn, index) => turnOf(turn, index, now))}${now.next && mark(now.next)}</ol>`;
