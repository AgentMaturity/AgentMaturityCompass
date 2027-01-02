// The plan of an agent beside the chat: its job, what it may use, its rules, its tests, and the next step. The page of the
// project has all of it and every press. Here it can be read, its first questions can be answered, and one button leads on.
import { apiNativeRequest } from "../../api.js";
import { html } from "../../look/html.js";
import { btn } from "../../look/kit.js";
import { ico } from "../../look/icons.js";
import { chatWith } from "../../home/facts.js";
import { besideNow, showBeside } from "../made.js";
import { answersFromPlan, riskName } from "../../make/answers.js";
import { askAgain, askBox, focusQuestion, nextQuestion, openQuestions, putOff, saveAnswer, writePlan } from "./questions.js";

const LOOK_AGAIN = 15_000; // milliseconds
const PARTS = [["aspire", "Job"], ["assemble", "Setup"], ["adapt", "Rules"], ["activate", "Go live"]];
const keyOf = (id) => `agent ${id}`, list = (value) => (Array.isArray(value) ? value : []);
const page = (id) => `./a4Project?project=${encodeURIComponent(id)}`;

/** Reads the project, and the answers about the job as they were last saved. */
async function read(id) {
  const at = `/api/v1/a4/projects/${encodeURIComponent(id)}`;
  const [found, saved, ready] = await Promise.all([apiNativeRequest(at), apiNativeRequest(`${at}/revisions`),
    apiNativeRequest(`${at}/readiness`).catch((error) => { if (error.status === 401) throw error; return null; })]);
  const last = list(saved.revisions).filter(({ stage }) => stage === "aspire").at(-1);
  const answers = last ? list((await apiNativeRequest(`${at}/revisions/${last.revisionNo}/resolved`)).spec?.answers) : [];
  return { project: found.project ?? found, readiness: ready?.readiness ?? ready, saved: answers, plan: answersFromPlan(answers) };
}

const isAsked = ({ project, readiness }) => project.stage === "aspire" && project.step === "asked" && !project.hold && readiness?.allowed?.ask?.allowed === true;

/** What comes next, as [the sentence, the button, where it leads]. Without an address the button is a press of this pane. */
function nextStep(known, open) {
  const { project, readiness } = known, id = project.projectId, understood = list(readiness?.items).find((item) => item.id === "ask_complete")?.status === "READY";
  if (project.stage === "retired") return ["This agent has ended. Its records stay.", "Open the plan", page(id)];
  if (project.hold) return ["This agent is paused. An owner can start it again.", "Open the plan", page(id)];
  // Its run is closed, and only other people can add to it: the same end as on the page of the project (a4Start.js).
  if (project.stage === "assemble" && project.worksHere && readiness?.allowed?.review?.reasonCodes?.some((code) => /^(BUILD|SESSION|NATIVE)_/.test(code)) !== true)
    return ["It is set up. You can use it here.", "Talk to it", chatWith(project.agentId)];
  if (open > 0 && isAsked(known)) return [`${open === 1 ? "One question is" : `${open} questions are`} still open. Nobody can say yes to the plan before that.`, "Ask me again", null, "agent-ask-again"];
  if (isAsked(known) && !understood) return ["Everything is said. AMC puts it together as a plan, without an AI, and you check it.", "Write the plan", null, "agent-write"];
  const [kind, given] = { proposed: ["direction", "direction_approved"], reviewed: ["completion", "completion_approved"] }[project.step] ?? [];
  const gate = kind && (readiness?.nextGate ?? readiness?.gates?.[kind]), own = readiness?.selfApprovalAllowed === true && gate?.required === 1;
  if (gate?.status === "DENIED") return ["The answer was no. Change an answer to make a new plan.", "Open the plan", page(id)];
  const yes = (text) => (own ? [`${text} You may say it yourself.`, "Read it and decide"] : [text, "See who says yes"]);
  const [says, does] = {
    asked: ["AMC shows what it understood, and you check it.", "Check what AMC understood"], understood: ["AMC shows what it understood, and you check it.", "Check what AMC understood"],
    explained: ["The plan is ready to be read.", "Read the plan"], proposed: yes("The plan needs its yes before anything is built."),
    direction_approved: ["The plan has its yes. Now it can be carried out.", "Carry out the plan"], built: ["This part is done. The result needs a check before it counts.", "Check the result"],
    reviewed: yes("The result needs its yes."), completion_approved: ["This part has its yes.", "Go on"]
  }[gate?.status === "QUORUM_MET" ? given : project.step] ?? ["", "Open the plan"];
  return [says, does, page(id)];
}

const row = (icon, title, text, open) => html`<section class="c-forge-row${open && " is-open"}">${ico(icon, 20)}<div><h3>${title}</h3><p dir="auto">${text}</p></div></section>`;

async function draw(api, id, from) {
  const [known, { safetyWords }] = await Promise.all([read(id), import("../../a4Plain.js")]);
  const { project, plan } = known, { answers, risk } = plan, not = "Not said yet.";
  const at = PARTS.findIndex(([stage]) => stage === project.stage), never = answers.never.join(". ");
  const open = openQuestions(plan).length, asks = isAsked(known) && nextQuestion(plan, id);
  const rules = [never && `Never: ${never}.`, risk && `Its risk is ${riskName(risk)}.`].filter(Boolean).join(" ");
  const [says, does, to, act] = nextStep(known, open);
  showBeside(api, { key: keyOf(id), name: project.name, from,
    inside: html`<div class="c-forge"><ol class="c-forge-way" aria-label="The four parts of a plan">${PARTS.map(([, name], index) =>
      html`<li${index === at && html` aria-current="step"`}${index < at && html` class="is-done"`}>${index < at && ico("check", 16)}${name}${index < at && html`<span class="sr"> done</span>`}</li>`)}</ol>
      ${row("edit", "Its job", answers.job || not, !answers.job)}${row("folder", "What it may use", answers.read.join(", ") || not, answers.read.length === 0)}${
      row("lock", "Its rules", rules || not, !rules)}${row("check", "Its tests", html`${answers.good && `A good answer: ${answers.good.replace(/[.\s]+$/, "")}. `}${project.safetyTest ? safetyWords(project.safetyTest) : "No test has run yet."}`, !project.safetyTest)}
      ${!project.deployedReleaseId && !project.worksHere && html`<p class="tiny">It does not work yet. Nothing starts before the plan has its yes.</p>`}</div>`,
    foot: asks ? askBox(asks, id, open) : html`<p class="c-forge-next">${says}</p><div class="actions">${btn(does, to ? { to, go: true } : { act, val: id, go: true })}${to !== page(id) && btn("Open the plan", { to: page(id), quiet: true })}</div>` });
  return project.headSeq;
}

let timer = 0, seen = { id: "", seq: -1 };
/** Looks for something new while the plan stands there and somebody looks at the page. */
async function look(api) {
  const { id, seq } = seen;
  if (besideNow() !== keyOf(id)) return stop();
  if (document.hidden) return;
  try {
    const found = await apiNativeRequest(`/api/v1/a4/projects/${encodeURIComponent(id)}`), { headSeq } = found.project ?? found;
    if (headSeq !== seq && besideNow() === keyOf(id)) seen = { id, seq: await draw(api, id) };
  } catch { stop(); } // the plan stays as it was read; opening it again says what is wrong
}
let again = () => undefined;
function stop() {
  clearInterval(timer);
  removeEventListener("focus", again);
}

export async function showPlan(api, id, from) {
  stop();
  seen = { id, seq: await draw(api, id, from) };
  again = () => { void look(api); };
  timer = setInterval(again, LOOK_AGAIN);
  addEventListener("focus", again);
}

async function redraw(api, id) {
  seen = { id, seq: await draw(api, id) };
  focusQuestion();
}
/** Runs one write. When AMC refuses, the reason stands where the person is, and what was typed stays there. */
async function press(form, work) {
  const wrong = form?.querySelector(".c-wrong");
  if (wrong) wrong.textContent = "";
  try { await work(); }
  catch (error) {
    if (error.status === 401 || !wrong) throw error;
    const { refusal } = await import("../../make/words.js");
    wrong.textContent = refusal(error).filter(Boolean).join(" ");
  }
}

export const planActs = {
  "agent-plan"(id, button, api) {
    api.shut();
    return showPlan(api, id, button);
  },
  "agent-answer": (id, form, api) => press(form, async () => {
    if (!await saveAnswer(api.me, form, await read(id))) return void (form.querySelector(".c-wrong").textContent = "Choose something, or write it in your own words.");
    await redraw(api, id);
    api.say("Saved.");
  }),
  "agent-later"(value, _, api) {
    putOff(value);
    return redraw(api, value.split(" ")[0]);
  },
  "agent-ask-again"(id, _, api) {
    askAgain();
    return redraw(api, id);
  },
  async "agent-write"(id, _, api) {
    await writePlan(api.me, await read(id));
    location.assign(page(id));
  }
};
