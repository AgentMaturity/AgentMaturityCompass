// The page of the five questions: what it reads, what each press does, and the three writes that make a new agent.
// A first visit is ./a4?new=1, with an idea &pack=<id>. The answers of an agent that exists are ./a4?new=1&project=<id>.
import { clock, day } from "../look/dates.js";
import { refusalRepairs } from "../a4Plain.js";
import { packAnswers, packIdOf } from "../a4Pack.js";
import { isA4StorageHold } from "../a4StorageHold.js";
import { canCreate, isOwner } from "../a4Who.js";
import { apiGet, apiNativeRequest } from "../api.js";
import { html } from "../look/html.js";
import { btn } from "../look/kit.js";
import { LAST, NOTHING, QUESTIONS, answersFromPlan, answersToSend, changedAnswers, countAnswered, emptyAnswers, folderName, fromIdea, isSettled, nextOpen } from "./answers.js";
import { allIdeas, fieldId, ideaOrOwn, planAddress, renderBrief as normalBrief } from "./briefView.js";
import { inBox } from "./box.js";
import { serverBox } from "./needs.js";
import { inChat } from "./partQuestions.js";
import { refusal, surelyRefused } from "./words.js";

import { chatForm, fromChat, saveChat } from "./chatBrief.js";

export const renderBrief = state => state.view === "chat" ? chatForm(state) : normalBrief(state);
const A4 = "/api/v1/a4";
const DRAFT = "amc.brief", CHAT = "amc.brief.chat";
const listOf = (data, key) => (Array.isArray(data?.[key]) ? data[key] : []);
const newId = () => crypto.randomUUID();

/* ---- what the browser keeps until the agent exists ---- */

function takeKept(key, keep) {
  try {
    const found = JSON.parse(sessionStorage.getItem(key) ?? "null");
    if (!keep) sessionStorage.removeItem(key);
    return found !== null && typeof found === "object" ? found : null;
  } catch { return null; }
}
const draftOf = (projectId) => `${DRAFT}.${projectId}`;
/** A reload must not cost five answers. Nothing is kept once the agent has a plan. */
function keep(state) {
  if (isSettled(state) || state.view !== "brief") return;
  if (state.project) {
    const { at, answers, field, risk, user, project } = state;
    try { sessionStorage.setItem(draftOf(project.projectId), JSON.stringify({ at, answers, field, risk, user, head: project.headSeq })); } catch { /* no storage: the page itself still has them */ }
    return;
  }
  const { at, answers, name, field, risk, idea, rules, expertise, practice, agentId, sent, user } = state;
  // After a reload in the middle of a write nobody knows whether it arrived, so the same request goes out again.
  const stuck = state.busy ? { words: refusal(null), sure: false } : state.stuck;
  try { sessionStorage.setItem(DRAFT, JSON.stringify({ at, answers, name, field, risk, idea, rules, expertise, practice, agentId, sent, stuck, user })); } catch { /* no storage: the page itself still has them */ }
}

/* ---- reading ---- */

const blank = { view: "brief", at: 0, answers: emptyAnswers(), name: "", field: "", risk: "", idea: null, rules: [], expertise: "novice", practice: false, agentId: "",
  ideas: [], hint: "", sent: {}, busy: 0, stuck: null, project: null, mayChange: true };

/** The state of the page, or null when a page of today has to answer: a storage stop, no approval rules yet, the preview off. */
export async function loadBrief(me, params, source = null) {
  if (me.userId === "local-demo" || params.has("try")) return null;
  let options, projects;
  try {
    options = await apiNativeRequest(`${A4}/options`);
    projects = params.has("new") ? null : listOf(await apiNativeRequest(`${A4}/projects`), "projects");
  } catch (error) {
    if (isA4StorageHold(error) || error?.code === "A4_PREVIEW_DISABLED" || error?.status === 404) return null;
    throw error;
  }
  const workspace = options.workspace ?? {};
  const setup = ["new", "repair"].includes(workspace.start?.approvalSetup);
  if (projects?.length || (setup && !source)) return null;
  const project = params.get("project");
  const first = { ...blank, workspace, me, user: me.userId };
  if (project) {
    const found = await savedAnswers(project), mine = found.filling && takeKept(draftOf(project), true);
    // Somebody else may have answered in the meantime: then the answers of the server count.
    return { ...first, ...found, ...(mine?.user === me.userId && mine.head === found.project.headSeq && { at: mine.at, answers: mine.answers, field: mine.field, risk: mine.risk }) };
  }
  if (!canCreate(me, options)) return { ...first, view: "no" };
  if (source) return { ...await fromChat(source), setup };
  const chat = takeKept(CHAT), kept = takeKept(DRAFT, true);
  if (chat && typeof chat.text === "string") return { ...first, chat: String(chat.title ?? ""), answers: { ...emptyAnswers(), job: chat.text.slice(0, 2000) } };
  return kept?.user === me.userId && !params.has("pack") ? { ...first, ...kept } : { ...first, wanted: packIdOf(params.get("pack")) };
}

async function savedAnswers(projectId) {
  const at = `${A4}/projects/${encodeURIComponent(projectId)}`;
  const [found, revisions, ready] = await Promise.all([apiNativeRequest(at), apiNativeRequest(`${at}/revisions`), apiNativeRequest(`${at}/readiness?stage=aspire`).catch(() => null)]);
  const project = found.project ?? found;
  const last = listOf(revisions, "revisions").filter((row) => row.stage === "aspire").at(-1);
  const revision = last ? await apiNativeRequest(`${at}/revisions/${last.revisionNo}/resolved`) : null;
  const saved = listOf((revision?.revision ?? revision)?.spec, "answers");
  const plan = answersFromPlan(saved);
  const who = project.members?.find((member) => member.principalKey === last?.createdByKey)?.username;
  const by = last && `${who ? `${who} saved` : "Saved"} them on ${day(last.ts)} at ${clock(last.ts)}.`;
  const mayChange = (ready?.readiness ?? ready)?.allowed?.[project.stage === "aspire" ? "ask" : "reopen"]?.allowed !== false;
  const wants = { field: !plan.field, risk: !plan.risk };
  const filling = mayChange && project.stage === "aspire" && project.step === "asked" && (countAnswered(plan.answers) < LAST || wants.field || wants.risk);
  return { ...plan, name: plan.name || project.name, project, saved, by, wants, filling, at: filling ? nextOpen(plan.answers) : LAST, mayChange };
}

/** What may come later than the question itself. A read that fails says so on the page. */
export function readLater(api) {
  const { me, wanted, project, ais } = api.state;
  if (api.state.view !== "brief" || ais !== undefined || api.state.asked) return;
  api.set({ asked: true });
  const scope = `/api/v1/native-tasks/options?agentId=${encodeURIComponent(project?.agentId ?? "default")}`;
  void apiNativeRequest(scope).then((found) => {
    const tool = listOf(found.scope, "tools").find((entry) => entry.name === "fs.read");
    return { ais: listOf(found, "providers").filter((ai) => ai.id !== "stub"), usual: inChat(found)[0]?.label, reads: tool ? listOf(tool, "paths").map(folderName) : found.scope?.ready ? [] : null };
  }, () => ({ ais: null, reads: null })).then(api.draw);
  if (isOwner(me)) void apiGet("/users").then((found) => ({ people: listOf(found, "users") }), () => ({ people: null })).then(api.draw);
  if (project) return;
  void apiNativeRequest(`${A4}/starters`).then((found) => {
    api.draw({ ideas: listOf(found, "starters") });
    if (wanted) return takeIdea(wanted, api);
  }, () => undefined);
}

/* ---- what a press does ---- */

const typed = (at) => document.getElementById(fieldId(at));
/** The frame gives typed words back after a drawing, so a field that takes a new value is emptied first. */
const letGo = (field) => { if (field) field.value = field.defaultValue; };
function change(api, patch) {
  api.draw({ hint: "", fresh: undefined, ...patch });
  keep(api.state);
}
const withAnswer = ({ answers }, id, value) => ({ ...answers, [id]: value, later: answers.later.filter((other) => other !== id) });

/** What stands in the first field now. */
const jobNow = ({ state }) => typed(0)?.value.trim() ?? state.answers.job;
/** The words of the person in it, or "". The sentence of an idea becomes theirs when they change it. */
const ownJob = (api) => (jobNow(api) === api.state.idea?.task ? "" : jobNow(api));

/** An idea goes into an empty field. Where the person wrote something, it asks first and keeps their words. */
async function takeIdea(id, api, sure = false) {
  const idea = api.state.ideas.find((entry) => entry.id === id);
  if (!idea) return;
  if (ownJob(api) && !sure) return inBox(api, `Take the idea ${idea.name}?`, ideaOrOwn(idea, ownJob(api)));
  const pack = await apiGet(`/industry-packs/${encodeURIComponent(id)}`).then((found) => found.pack ?? found, () => null);
  const { name, description, never, check, digest, stationId, riskTier, task } = idea, { field, risk } = api.state, job = ownJob(api);
  const own = job ? { job, field, risk } : api.state.idea?.own;
  letGo(typed(api.state.at));
  change(api, { at: 0, idea: { id, name, description, never, check, digest, stationId, riskTier, task, own }, ...fromIdea(idea),
    rules: pack ? packAnswers(pack).constraints.split("\n").filter(Boolean) : [], answers: withAnswer(api.state, "job", task) });
}
/** Without the idea the own words are back, or the field is empty again. What the person changed in its sentence is theirs too, and stays. */
function leaveIdea(api) {
  const { idea: { own }, field } = api.state, job = ownJob(api) || own?.job || "";
  letGo(typed(0));
  change(api, { idea: null, rules: [], risk: own?.risk ?? "", field: own?.field || field, answers: withAnswer(api.state, "job", job) });
}

/** Takes what stands in the field of this question. Says what is missing, and changes nothing then. */
function takeAnswer(api) {
  const { at, answers, field, idea, project } = api.state, question = QUESTIONS[at], input = typed(at);
  const words = input?.value.trim() ?? "";
  const value = question.many ? (words && !answers[question.id].includes(words) ? added(answers[question.id], words) : answers[question.id]) : words;
  if (!value.length) return api.draw({ hint: question.many ? "Choose at least one, or write your own." : "Write a few words first." });
  if (!isSettled(api.state) || question.id !== "job") letGo(input);
  if (question.id === "job" && !field && !idea && !project) return change(api, { answers: withAnswer(api.state, "job", value), hint: "Choose the field too. AMC needs it to find the rules that count." });
  return { answers: withAnswer(api.state, question.id, value) };
}
const added = (list, value) => (value === NOTHING ? [NOTHING] : [...list.filter((other) => other !== NOTHING), value]);

/** What stands in the field of this question, as its answer. A press that leaves the question must not lose words. */
function withTyped({ state }) {
  const { at, answers } = state, question = QUESTIONS[at], input = typed(at), words = input?.value.trim();
  if (!input || input.value === input.defaultValue || question.many && !words) return answers;
  letGo(input);
  return withAnswer(state, question.id, question.many ? added(answers[question.id].filter((other) => other !== words), words) : words);
}
/** A new question stands on the page: the keyboard and the screen reader go to it. */
function readQuestion() {
  const title = document.querySelector("main h1");
  title.tabIndex = -1;
  title.focus({ preventScroll: true });
}
/** After a clear no the answers may change again. The agent stays, if there is one, and takes the new answers. */
const loose = ({ sent: { projectId, seq } }) => ({ stuck: null, sent: projectId ? { projectId, seq } : {} });

export const briefActs = {
  "save-chat": saveChat,
  idea: (id, _button, api) => { api.shut(); return takeIdea(id, api); },
  "idea-sure": (id, _button, api) => { api.shut(); return takeIdea(id, api, true); },
  noidea: (_id, _button, api) => leaveIdea(api),
  ideas: (_value, _button, api) => inBox(api, "Ideas for an agent", allIdeas(api.state.ideas)),
  field: (field, _button, api) => change(api, { field }),
  risk: (risk, _button, api) => change(api, { risk }),
  level: (expertise, _button, api) => change(api, { expertise, more: true }),
  alone: (value, _button, api) => change(api, { practice: value === "yes", more: true }),
  server: (_value, _button, api) => inBox(api, "What a server needs", serverBox(api.state.workspace.start?.deployNote)),
  take(value, _button, api) {
    const { at } = api.state;
    letGo(typed(at));
    change(api, { answers: withAnswer(api.state, QUESTIONS[at].id, value) });
  },
  choose(value, _button, api) {
    const { id } = QUESTIONS[api.state.at], list = api.state.answers[id];
    change(api, { answers: withAnswer(api.state, id, list.includes(value) ? list.filter((other) => other !== value) : added(list, value)) });
  },
  more(_value, _button, api) {
    const { at, answers } = api.state, { id } = QUESTIONS[at], input = typed(at), value = input.value.trim();
    if (!value) return input.focus();
    letGo(input);
    change(api, { answers: withAnswer(api.state, id, answers[id].includes(value) ? answers[id] : added(answers[id], value)) });
  },
  turn(at, _button, api) {
    const { busy, stuck } = api.state;
    if (busy) return;
    if (stuck && !stuck.sure) return api.toast("AMC has to know first whether this was saved. Press “Try again”.");
    change(api, { at: Number(at), ...(!isSettled(api.state) && { answers: withTyped(api) }), ...(stuck && loose(api.state)) });
    readQuestion();
  },
  later(_value, _button, api) {
    const { at, answers } = api.state, { id } = QUESTIONS[at], next = { ...answers, later: [...answers.later, id] };
    letGo(typed(at));
    change(api, { answers: next, at: isSettled(api.state) ? LAST : nextOpen(next) });
  },
  async next(_value, _button, api) {
    const taken = takeAnswer(api);
    if (!taken) return;
    if (isSettled(api.state)) return askToChange(taken.answers, api);
    const { at } = api.state;
    change(api, { ...taken, at: nextOpen(taken.answers), fresh: at });
    api.say(`${QUESTIONS[at].short}: kept.`);
    readQuestion();
  },
  write: (_value, _button, api) => (api.state.project ? fill(api) : write(api)),
  unstick: (_value, _button, api) => change(api, loose(api.state)),
  leave(_value, _button, api) {
    takeKept(DRAFT);
    location.assign(planAddress(api.state.sent.projectId));
  },
  change: (_value, form, api) => saveChange(form.elements.reason?.value.trim() ?? "", api)
};

/* ---- three writes make a new agent ---- */

/** Name, risk and field are there, or the page says which one is missing. */
function readName(api) {
  const { idea, risk, field, name, agentId } = api.state;
  const now = { name: (document.getElementById("m-name-in")?.value ?? name).trim(), agentId: (document.getElementById("m-agent")?.value ?? agentId).trim() };
  const hint = !now.name ? "Give it a name first." : !risk && !idea ? "Say how much could go wrong. AMC asks for stricter checks when the risk is high."
    : !field ? "Choose its field in the first question." : now.agentId && !/^[a-z0-9][a-z0-9_-]{0,127}$/.test(now.agentId)
      ? "The id of an agent has small letters, digits, _ and - only. Leave it empty for a new agent." : "";
  api.set(now);
  if (hint) return api.draw({ hint });
  return true;
}

/** Each write has one id for good, so the same press twice, or a second try, never makes a second agent. */
async function write(api) {
  const { busy, stuck } = api.state, again = stuck !== null && !stuck.sure;
  if (busy || !stuck && !readName(api)) return;
  const state = api.state;
  const sent = { ...state.sent, create: state.sent.create ?? { clientRequestId: newId(), name: state.name, expertise: state.expertise, ...(state.agentId && { agentId: state.agentId }),
    ...(state.idea && { packId: state.idea.id, packDigest: state.idea.digest }), ...(state.practice && { practice: true }) } };
  try {
    change(api, { sent, stuck: null, busy: 1 });
    if (!sent.projectId) remember(api, sent, await post(api, "/projects", sent.create), 2);
    const base = `/projects/${encodeURIComponent(sent.projectId)}/stages/aspire`;
    sent.answers ??= { clientRequestId: newId(), expectedHeadSeq: sent.seq, answers: answersToSend(state) };
    if (!sent.answered) { remember(api, sent, await post(api, `${base}/answers`, sent.answers), 3); sent.answered = true; }
    sent.understand ??= { clientRequestId: newId(), expectedHeadSeq: sent.seq };
    await post(api, `${base}/understand`, sent.understand);
    takeKept(DRAFT);
    location.assign(planAddress(sent.projectId));
  } catch (error) {
    // Refused writes get a fresh id for the next try. Without a clear answer the same request has to go out again.
    const sure = surelyRefused(error, again);
    if (sure) delete sent[sent.answered ? "understand" : sent.projectId ? "answers" : "create"];
    const words = refusal(error);
    change(api, { busy: 0, sent: { ...sent }, stuck: { words: { ...words, repairs: refusalRepairs(error), hold: isA4StorageHold(error) }, sure, wrong: error?.status === 400 } });
  }
}
const post = (api, path, body) => apiNativeRequest(A4 + path, { method: "POST", body, nativeCsrfToken: api.me.nativeCsrfToken });
function remember(api, sent, done, busy) {
  Object.assign(sent, { projectId: done.projectId ?? sent.projectId, seq: done.seq });
  change(api, { sent: { ...sent }, busy });
}

/* ---- a change of an agent that exists ---- */

/** A change costs a running request, and once the job is signed off only an owner can open it again. Say so first. */
function askToChange(answers, api) {
  const { project, busy } = api.state, open = project.stage === "aspire";
  if (busy) return;
  api.set({ next: answers });
  if (open && project.step === "asked") return saveChange("", api);
  const text = open ? "A change ends an open request, and you ask again." : "The job of this agent was signed off already. A change goes back to its first part, and everything after it is done again.";
  return inBox(api, "Change this answer?", html`<h2 tabindex="-1">Change this answer?</h2><p>${text}</p><form data-act="change">${!open && html`<label class="m-field"><span>Why does it change?</span><textarea name="reason" rows="2" maxlength="2000" required></textarea></label>`}
    <div class="actions"><button type="submit" class="btn go">Save the change</button>${btn("Keep it as it is", { act: "amc-shut", quiet: true })}</div></form>`);
}

/** What an agent still misses goes out together, so its plan is written once. */
function fill(api) {
  const { wants, field, risk, answers } = api.state;
  const hint = wants.field && !field ? "Choose its field first." : wants.risk && !risk ? "Say how much could go wrong. AMC asks for stricter checks when the risk is high." : "";
  if (hint) return api.draw({ hint });
  api.set({ next: answers });
  return saveChange("", api);
}

async function saveChange(reason, api) {
  const { project, saved, next, name, field, risk, rules, busy, filling } = api.state;
  if (busy) return;
  // Risk, strictness and field change on the plan itself. From here they go out only when the server has none.
  const has = new Set(saved.map(({ questionId }) => questionId));
  const answers = changedAnswers(saved, answersToSend({ answers: next, name, field, risk, rules }).filter(({ questionId }) => !["stations", "riskTier", "governance"].includes(questionId) || filling && !has.has(questionId)));
  api.shut();
  if (!answers.length) return filling ? location.assign(planAddress(project.projectId)) : change(api, { answers: next, at: LAST });
  const base = `/projects/${encodeURIComponent(project.projectId)}`;
  change(api, { busy: 1 });
  try {
    let seq = project.headSeq;
    if (project.stage !== "aspire") ({ seq } = await post(api, `${base}/reopen`, { clientRequestId: newId(), expectedHeadSeq: seq, reason, toStage: "aspire" }));
    ({ seq } = await post(api, `${base}/stages/aspire/answers`, { clientRequestId: newId(), expectedHeadSeq: seq, answers }));
    await post(api, `${base}/stages/aspire/understand`, { clientRequestId: newId(), expectedHeadSeq: seq });
    takeKept(draftOf(project.projectId));
    location.assign(planAddress(project.projectId));
  } catch (error) {
    // The words stay in the field. The head may have moved, so the next press starts from what the server has now.
    const now = await savedAnswers(project.projectId).catch(() => null);
    const job = filling ? next.job : now?.answers.job ?? api.state.answers.job;
    const repairs = refusalRepairs(error);
    change(api, { busy: 0, hint: repairs.length ? repairs : refusal(error).join(" "), ...(now && { project: now.project, saved: now.saved }),
      answers: { ...next, job }, jobDraft: api.state.jobDraft === job ? undefined : api.state.jobDraft });
  }
}

/** Enter in a field does what the button beside it does. Shift and Enter makes a new line. */
export function mountBrief(main, api) {
  if (api.state.view === "chat") return;
  const enter = (event) => {
    const act = event.target.dataset?.enter;
    if (!act || event.key !== "Enter" || event.shiftKey || event.isComposing) return;
    event.preventDefault();
    main.querySelector(`button[data-act="${act}"]`)?.click();
  };
  const name = (event) => {
    // A job draft belongs to this open page. Saving another paper must not submit it.
    if (isSettled(api.state) && event.target.id === fieldId(0)) {
      const jobDraft = event.target.value === api.state.answers.job ? undefined : event.target.value;
      api.set({ jobDraft });
      main.querySelector("#m-job-note").hidden = jobDraft === undefined;
      return;
    }
    if (event.target.id !== "m-name-in") return;
    api.set({ name: event.target.value }); // a look at one of the papers does not lose it
    main.querySelector("#m-name").textContent = event.target.value.trim() || "New agent";
  };
  main.addEventListener("keydown", enter);
  main.addEventListener("input", name);
  readLater(api);
  return () => { main.removeEventListener("keydown", enter); main.removeEventListener("input", name); };
}
