// How the page of the five questions looks: one question on glass, and the folder that takes a paper for every answer.
import { html } from "../look/html.js";
import { ico } from "../look/icons.js";
import { btn } from "../look/kit.js";
import { FIRST_YES } from "../a4Plain.js";
import { FIELDS, LAST, NOTHING, QUESTIONS, RISKS, countAnswered, fieldName, isAnswered, isSettled, isStrict, riskName, shown } from "./answers.js";
import { pic } from "./pics.js";
import { needs } from "./needs.js";

/** The headline of a page: a quiet line that says where we are, and the line that counts. */
export const lead = (quiet, loud, text) => html`<header class="m-lead"><h1><span>${quiet}</span> ${loud}</h1>${text && html`<p>${text}</p>`}</header>`;
export const backTo = (to, label) => html`<a class="m-back" href="${to}">${pic("back", 20)}<span>${label}</span></a>`;
export const note = (picture, title, text) => html`<div class="m-note">${pic(picture, 22)}<p><strong>${title}</strong> ${text}</p></div>`;

export const pill = (act, value, label, on, picture) => html`<button type="button" class="pill" data-act="${act}" data-val="${value}" aria-pressed="${String(on)}">${
  on ? ico("check", 18) : picture && pic(picture, 18)}<span>${label}</span></button>`;
const repairs = lines => html`<ul class="m-hint" data-result>${lines.map(({ words, id }) => html`<li>${words} <small>(${id})</small></li>`)}</ul>`;
export const sayWhy = state => Array.isArray(state.hint) ? repairs(state.hint) : state.hint && html`<p class="m-hint" data-result>${state.hint}</p>`;
export const fieldId = (at) => `m-in-${at}`;

const bigText = ({ id, ask, hint }, at, value) => html`<textarea class="m-text" id="${fieldId(at)}" name="${id}" rows="${id === "job" || id === "good" ? 2 : 1}"
  maxlength="2000" aria-label="${ask}" placeholder="${hint}" data-enter="next">${value}</textarea>`;
const oneMore = ({ hint }, at) => html`<div class="m-more"><input type="text" id="${fieldId(at)}" maxlength="300" aria-label="${hint}" placeholder="${hint}" data-enter="more">${
  btn("Add", { act: "more" })}</div>`;

const fields = (state) => html`<div class="m-choice"><p id="m-field-name">Which field is it for?</p><div class="pills" role="group" aria-labelledby="m-field-name">${
  FIELDS.map(([field, name]) => pill("field", field, name, state.field === field, field))}</div><p class="small soft">It says which rules AMC looks at. If none fits, choose Technology.</p></div>`;
/** Up to four ideas from AMC's own list, each of another field, and a way to all of them. */
function ideas(state) {
  if (state.project) return ""; // a change of the job sends neither the field nor the risk
  if (state.idea) return html`<p class="m-idea">${pic(state.idea.stationId, 20)}<span>From the idea <strong>${state.idea.name}</strong>. Its risk is ${riskName(state.idea.riskTier)}${
    isStrict(state.idea.riskTier) && !state.practice && ", so somebody else has to say yes"}. An AI wrote these ideas, and they are no legal advice.</span>${btn("Leave the idea", { act: "noidea", quiet: true })}</p>`;
  const few = FIELDS.map(([field]) => state.ideas.find((idea) => idea.stationId === field)).filter(Boolean).slice(0, 3);
  return html`${few.length > 0 && html`<div class="pills">${few.map((idea) => pill("idea", idea.id, idea.name, false, idea.stationId))}${
    btn(`All ${state.ideas.length} ideas`, { act: "ideas", quiet: true })}</div>`}
    ${fields(state)}`;
}

function reading({ reads, answers }) {
  const offered = [...new Set([NOTHING, ...(reads ?? []), ...answers.read])];
  return html`<div class="pills" role="group" aria-label="What it may read">${offered.map((value) => pill("choose", value, value, answers.read.includes(value), value === NOTHING ? undefined : "folder"))}</div>`;
}
const readingNotes = ({ reads }) => html`${note("file", "AMC writes this into the plan.", reads === undefined ? "Which folders an agent can really read is set for the whole workspace."
  : reads === null ? "AMC could not look up which folders agents can read in this workspace."
    : reads.length === 0 ? "No folder is open to agents in this workspace yet." : `What agents can really read is set for the whole workspace: ${reads.join(", ")}.`)}
  ${note("eye", "An online AI gets the text of these files.", "With an AI that runs on the computer of AMC, the text stays there.")}`;

/** What stands in the glass box for one question. */
function box(state) {
  const { at, answers } = state, question = QUESTIONS[at];
  if (question.id === "job") return html`${bigText(question, at, state.jobDraft ?? answers.job)}${ideas(state)}`;
  if (question.id === "read") return html`${reading(state)}${oneMore(question, at)}${readingNotes(state)}`;
  if (question.id === "never") {
    const offered = [...new Set([...(state.idea?.never ? [state.idea.never] : []), ...question.pills, ...answers.never])];
    return html`<div class="pills" role="group" aria-label="What it must never do">${offered.map((value) => pill("choose", value, value, answers.never.includes(value)))}</div>${
      oneMore(question, at)}${note("eye", "This is written into the plan.", "The people who approve it read it. AMC cannot check a judgement like “decide for a person”.")}`;
  }
  const offered = question.id === "good" && state.idea?.check ? [state.idea.check, ...question.pills.slice(0, 2)] : question.pills;
  return html`${bigText(question, at, answers[question.id])}<div class="pills">${offered.map((value) => pill("take", value, value, answers[question.id] === value))}</div>${
    /outside/i.test(answers.readers) && question.id === "readers" && note("eye", "They cannot see what the agent did.", "Let a person in your team read an answer before it goes out.")}`;
}

export const row = (state, questions = QUESTIONS) => html`<div class="m-row">${(state.back ?? state.at > 0) && btn("Back", { act: "turn", val: state.back == null ? state.at - 1 : "back", quiet: true })}<span></span>${
  (questions[state.at].optional ?? (state.at > 0 && !isAnswered(state.answers, questions[state.at].id))) && btn("I do not know yet", { act: "later", quiet: true })}<button type="button" class="btn go" data-act="next" data-a4-q-next><span>${
  isSettled(state) ? "Save this answer" : "Next"}</span></button></div>`;

/* ---- the name, and what AMC must know before it writes ---- */

const risk = (state) => html`<div class="m-choice"><p id="m-risk-name">How much could go wrong? Think of the worst mistake it could make.</p>
  <div class="pills" role="group" aria-labelledby="m-risk-name">${RISKS.map(([value, name]) => pill("risk", value, name, state.risk === value))}</div></div>`;

/** Things most people never need: how much AMC explains, trying it alone, and an agent that exists already. */
function options({ workspace, expertise, practice, agentId, more }) {
  const facts = workspace.start ?? {}, alone = facts.practiceAvailable === true;
  return html`<details class="m-fold"${more && html` open`}><summary>More choices</summary><div>
    <div class="m-choice"><p id="m-level">How much should AMC explain?</p><div class="pills" role="group" aria-labelledby="m-level">${
      [["novice", "Everything"], ["practitioner", "The main points"], ["expert", "Only what is special"]].map(([value, name]) => pill("level", value, name, expertise === value))}</div></div>
    <div class="m-choice"><p id="m-who">${FIRST_YES.ask}</p><div class="pills" role="group" aria-labelledby="m-who">${
      pill("alone", "no", alone ? FIRST_YES.risk : FIRST_YES.other, !practice)}${alone && pill("alone", "yes", FIRST_YES.alone, practice)}</div>
      <p class="tiny">${alone ? FIRST_YES.why(facts.gateRules) : facts.practiceRefusal ?? "Real work needs a second person."}</p></div>
    <label class="m-field"><span>An agent that AMC knows already (its id)</span><input type="text" id="m-agent" value="${agentId}" maxlength="128" placeholder="Empty: AMC makes a new agent" spellcheck="false" autocomplete="off"></label>
  </div></details>`;
}

const stillOpen = (answers) => {
  const open = QUESTIONS.filter(({ id }) => !isAnswered(answers, id)).map(({ short }) => short);
  return open.length > 0 && note("later", `Still open: ${open.join(", ")}.`, "AMC writes down what you said. Nobody can say yes to the plan before these are answered.");
};
const writeRow = (state) => html`${sayWhy(state)}<div class="m-row"><span></span><button type="button" class="btn go" data-act="write"><span>Write the plan</span></button></div>`;
/** An agent that exists has its name. AMC asks only for what the server does not have yet. */
const rest = (state) => html`<div class="pane m-ask">${state.wants.field && fields(state)}${state.wants.risk && risk(state)}${stillOpen(state.answers)}${writeRow(state)}</div>`;
const finish = (state) => html`<div class="pane m-ask"><label class="m-named"><span class="sr">Its name</span><input type="text" id="m-name-in" name="name" maxlength="80" value="${state.name}"
    placeholder="For example: Visit Helper" autocomplete="off" data-enter="write"></label>
  ${!state.idea && risk(state)}${stillOpen(state.answers)}${options(state)}${writeRow(state)}</div>`;

/** The server did not take it, or did not answer. What was typed stays, and the same request goes out again. */
export const stuck = ({ stuck: { words, sure, wrong }, sent, answers, part }) => {
  const made = Boolean(sent?.projectId), change = sure && made && wrong; // the same answers would be refused once more
  return html`<div class="pane m-ask m-stuck" data-result><h2${words.hold && html` id="a4StorageHold"`}>${words[0]}</h2>${words.repairs?.length ? repairs(words.repairs) : html`<p>${words[1]}</p>`}
  ${made && html`<p>The agent exists already. AMC goes on where it stopped.${!sent.answered && countAnswered(answers) > 0 && " If you open it now, the answers on this page are lost."}</p>`}
  <div class="actions">${part ? html`${btn(sure ? "Change an answer" : "Try again", { act: sure ? "unstick" : "write", go: true })}${btn("Back to the plan", { act: "leave", quiet: true })}` : html`${change && btn("Change an answer", { act: "unstick", go: true })}${
  made || !sure ? btn("Try again", { act: "write", go: !change }) : btn("Go back", { act: "unstick", go: true })}${
  sure && made && !change && btn("Change an answer", { act: "unstick" })}${made ? btn("Open what is there", { act: "leave", quiet: true }) : !sure && btn("Look at your agents", { to: "./fleet", quiet: true })}`}</div></div>`;
};
export const writing = ({ busy, project }) => html`<div class="pane m-ask" data-result><h2>${project ? "AMC saves the change." : "AMC writes the plan."}</h2><p>${project ? "" : `Step ${busy} of 3. `}Nothing runs yet.</p></div>`;
export const planAddress = (id) => `./a4Project?project=${encodeURIComponent(id)}&stage=aspire`;
export const briefAddress = (id) => `./a4?new=1&project=${encodeURIComponent(id)}`;

/* ---- the folder ---- */

const FRONT = "M1.5 46V23C1.5 9 9 1.5 23 1.5H206C246 1.5 248 46 290 46H432A26.5 26.5 0 0 1 458.5 72.5V233.5A26.5 26.5 0 0 1 432 260H28A26.5 26.5 0 0 1 1.5 233.5Z";
function paper({ answers, at, fresh, mayChange }, { id, short }, index) {
  const done = isAnswered(answers, id);
  const cls = ["m-p", done ? "paper" : "open", at === index && "now", fresh === index && "fresh"].filter(Boolean).join(" ");
  return html`<li class="${cls}">${mayChange !== false && (done || answers.later.includes(id))
    ? html`<button type="button" class="m-strip" data-act="turn" data-val="${index}" aria-label="Change: ${short}"><b>${short}</b><span dir="auto">${done ? shown(answers[id]) : "Not known yet"}</span></button>`
    : html`<p class="m-strip"><b>${short}</b>${done && html`<span dir="auto">${shown(answers[id])}</span>`}</p>`}</li>`;
}
export function folder(state, questions = QUESTIONS) {
  const n = questions.filter(q => isAnswered(state.answers, q.id)).length, full = n === questions.length;
  return html`<section class="m-file${full && " full"}" data-lamp aria-label="Your answers"><ol>${questions.map((question, index) => paper(state, question, index))}</ol>
    <div class="m-front"><svg viewBox="0 0 460 262" preserveAspectRatio="none" aria-hidden="true"><path d="${FRONT}"/></svg>
      <p><small>${full ? "Everything AMC needs" : `${n} of ${questions.length} answers`}</small><strong id="m-name" dir="auto">${state.name || "New agent"}</strong></p></div></section>`;
}

/* ---- the page ---- */

function headline(state) {
  const { at, answers, project, chat, by, mayChange } = state;
  if (project && !mayChange) return lead("These are the answers.", "You can read them here.", `You cannot change them now. The plan says what comes next.${by ? ` ${by}` : ""}`);
  if (isSettled(state) && at === LAST) return lead("These are your answers.", "Do you want to change one?",
    `Press a paper to change it. A change makes a new plan, and a new plan needs a new yes.${by ? ` ${by}` : ""}`);
  if (at === LAST) return lead(countAnswered(answers) === LAST ? "That is all AMC needs." : "AMC can start with this.",
    !project ? "Give it a name." : state.wants.field || state.wants.risk ? "Only this is left." : "Write the plan?",
    "Then AMC writes the plan, and you read it first. Nothing runs yet.");
  return lead(`Question ${at + 1} of ${LAST}.`, QUESTIONS[at].ask, chat && at === 0 ? `Taken from your chat “${chat}”. Change what does not fit.` : QUESTIONS[at].help);
}
const pane = (state) => (state.busy ? writing(state) : state.stuck ? stuck(state)
  : state.at < LAST ? html`<div class="pane m-ask">${box(state)}${sayWhy(state)}${row(state)}</div>`
    : isSettled(state) ? html`<div class="actions">${btn("Back to the plan", { to: planAddress(state.project.projectId), go: true })}</div>` : state.project ? rest(state) : finish(state));

export const renderBrief = (state) => (state.view === "no" ? notAllowed(state) : html`${state.project ? backTo(planAddress(state.project.projectId), "The plan") : backTo("./fleet", "Your agents")}
  <div class="m-brief" id="a4CreateForm"><div>${headline(state)}
    ${isSettled(state) && state.mayChange && html`<p id="m-job-note" class="m-hint" role="status"${state.jobDraft === undefined && html` hidden`}>Its job · Not saved yet</p>`}${pane(state)}</div>${folder(state)}</div>${needs(state)}`);

const notAllowed = ({ workspace }) => html`${backTo("./fleet", "Your agents")}<section class="m-empty" data-lamp>${lead(workspace.readOnly ? "This workspace only shows its records." : "Your role can read plans.",
  workspace.readOnly ? "Nothing new can start here." : "An owner or an operator starts a new agent.", "Ask one of them, or look at the agents that are here already.")}
  <div class="actions">${btn("See the agents", { to: "./fleet", go: true })}</div></section>`;

/** Every idea of AMC's list by field, in a box in front of the page. */
export const allIdeas = (ideas) => html`<h2>Ideas for an agent</h2><p>Each one brings a first sentence, its field and its risk. You can change the words.</p>
  <div class="m-all">${FIELDS.map(([field]) => [field, ideas.filter((idea) => idea.stationId === field)]).filter(([, found]) => found.length > 0).map(([field, found]) => html`<section><h3>${
    pic(field, 20)}${fieldName(field)}</h3>${found.map((idea) => html`<button type="button" data-act="idea" data-val="${idea.id}"><strong>${idea.name}</strong><small>${idea.description}</small></button>`)}</section>`)}</div>`;
/** Before an idea takes the place of the own words. */
export const ideaOrOwn = ({ id, name, task }, own) => html`<h2>Take the idea ${name}?</h2><p>Its sentence takes the place of yours. <strong>Leave the idea</strong> brings yours back.</p>
  <dl class="m-rows"><dt>You wrote</dt><dd dir="auto">${own}</dd><dt>The idea says</dt><dd>${task}</dd></dl>
  <div class="actions">${btn("Take the idea", { act: "idea-sure", val: id, go: true })}${btn("Keep my words", { act: "amc-shut", quiet: true })}</div>`;
