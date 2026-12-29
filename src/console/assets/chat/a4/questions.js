// The short questions about a new agent, one after the other, under its plan beside the chat. They are the questions of the page
// "Build an agent" (make/answers.js), and an answer goes into the same record. No AI gets it.
import { apiNativeRequest } from "../../api.js";
import { html } from "../../look/html.js";
import { btn } from "../../look/kit.js";
import { FIELDS, NOTHING, QUESTIONS, RISKS, answersToSend, changedAnswers, isAnswered } from "../../make/answers.js";

const ASKED = [...QUESTIONS.filter(({ id }) => id !== "job"),
  { id: "risk", ask: "How much could go wrong?", help: "Think of the worst mistake it could make. With a high risk somebody else has to say yes.", one: RISKS },
  { id: "field", ask: "Which field is it for?", help: "It says which rules AMC looks at. If none fits, choose Technology.", one: FIELDS }];
const FIXED = { risk: ["riskTier", "governance"], field: ["stations"] }; // these go out only with their own question
let later = { id: "", put: [] }; // what the person put off, while this page is open

const isOpen = (plan) => ({ id }) => (id in FIXED ? !plan[id] : !isAnswered(plan.answers, id));
export const openQuestions = (plan) => ASKED.filter(isOpen(plan));
/** The question that comes now, or undefined when all are answered or put off. */
export const nextQuestion = (plan, projectId) => openQuestions(plan).find(({ id }) => later.id !== projectId || !later.put.includes(id));

export function askBox({ id, ask, help, hint, pills = [], one }, projectId, left) {
  const offered = one ?? (id === "read" ? [NOTHING] : pills).map((words) => [words, words]);
  return html`<form class="c-forge-ask" data-act="agent-answer" data-val="${projectId}" data-question="${id}">
    <h3 id="c-forge-ask" tabindex="-1">${ask}</h3><p>${help}</p>
    <div class="pills" role="group" aria-labelledby="c-forge-ask">${offered.map(([value, name]) =>
      html`<label class="pill"><input type="${one ? "radio" : "checkbox"}" name="picked" value="${value}"${one && html` required`}><span>${name}</span></label>`)}</div>
    ${!one && html`<input type="text" name="words" maxlength="300" aria-label="${hint}" placeholder="${hint}" autocomplete="off">`}
    <p class="c-wrong" role="alert"></p>
    <div class="actions"><button type="submit" class="btn go"><span>Save this answer</span></button>${btn("I do not know yet", { act: "agent-later", val: `${projectId} ${id}`, quiet: true })}
      <span class="tiny">${left === 1 ? "The last question" : `${left} short questions`}</span></div></form>`;
}
export const focusQuestion = () => document.getElementById("c-forge-ask")?.focus({ preventScroll: true });

export function putOff(value) {
  const [projectId, id] = value.split(" ");
  later = { id: projectId, put: [...(later.id === projectId ? later.put : []), id] };
}

export const askAgain = () => { later = { id: "", put: [] }; };

/** What the form says, or null when it is empty. */
function valueOf(form, id) {
  const picked = [...form.querySelectorAll("[name=picked]:checked")].map(({ value }) => value), words = form.elements.words?.value.trim();
  const all = [...picked.filter((one) => !(words && one === NOTHING)), ...(words ? [words] : [])];
  if (all.length === 0) return null;
  return id in FIXED ? all[0] : id === "read" || id === "never" ? all : all.join("\n");
}

const post = (me, projectId, path, body) => apiNativeRequest(`/api/v1/a4/projects/${encodeURIComponent(projectId)}/stages/aspire/${path}`,
  { method: "POST", body: { clientRequestId: crypto.randomUUID(), ...body }, nativeCsrfToken: me.nativeCsrfToken });

/** Saves one answer with what the server has now. False when the form is empty. `saved`: the answers of the server, `plan`: the same as answersFromPlan reads them. */
export async function saveAnswer(me, form, { project, saved, plan }) {
  const { question } = form.dataset, value = valueOf(form, question);
  if (value === null) return false;
  const next = question in FIXED ? { ...plan, [question]: value } : { ...plan, answers: { ...plan.answers, [question]: value } };
  const others = Object.entries(FIXED).filter(([id]) => id !== question).flatMap(([, ids]) => ids);
  const answers = changedAnswers(saved, answersToSend({ ...next, name: plan.name || project.name })).filter(({ questionId }) => !others.includes(questionId));
  await post(me, project.projectId, "answers", { expectedHeadSeq: project.headSeq, answers });
  return true;
}
/** AMC puts the answers together. It is a press of a person, and no AI takes part. */
export const writePlan = (me, { project }) => post(me, project.projectId, "understand", { expectedHeadSeq: project.headSeq });
