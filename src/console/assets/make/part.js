// One part of an existing plan. Until the last press, each confirmed answer stays in this tab.
import { apiNativeRequest } from "../api.js";
import { isOwner } from "../a4Who.js";
import { refusalRepairs } from "../a4Plain.js";
import { modelsOf } from "../chat/server.js";
import { fill, html } from "../look/html.js";
import { btn } from "../look/kit.js";
import { answersFromPlan } from "./answers.js";
import { inBox } from "./box.js";
import { plainErrorText } from "../plainError.js";
import { refusal, surelyRefused } from "./words.js";
import { routePills } from "./partView.js";
import { STAGES, budgets, complete, liveRoute, neededFacts, otherAis, partAnswers, partQuestions, partValues, planWaits, problem, routes } from "./partQuestions.js";

const base = id => "/api/v1/a4/projects/" + encodeURIComponent(id);
const uuid = () => crypto.randomUUID();

async function latest(path, rows, stage) {
  const last = rows.filter(row => row.stage === stage).at(-1);
  if (!last) return [];
  const data = await apiNativeRequest(`${path}/revisions/${last.revisionNo}/resolved`);
  return (data.revision ?? data).spec.answers ?? [];
}

export async function loadPart(me, params) {
  const id = params.get("project"), path = base(id), part = params.get("part"), stage = STAGES[part];
  const [found, revisions, ready, options] = await Promise.all([apiNativeRequest(path), apiNativeRequest(path + "/revisions"),
    apiNativeRequest(path + "/readiness?stage=" + stage), apiNativeRequest("/api/v1/a4/options")]);
  const project = found.project ?? found, readiness = ready.readiness ?? ready;
  const [rows, prior, native] = await Promise.all([latest(path, revisions.revisions, stage),
    latest(path, revisions.revisions, part === "live" ? "assemble" : "aspire"),
    apiNativeRequest("/api/v1/native-tasks/options?agentId=" + encodeURIComponent(project.agentId)).catch(() => null)]);
  const earlier = partValues(prior), saved = partValues(rows), reopen = project.stage !== stage;
  const order = ["aspire", ...Object.values(STAGES)];
  const mayChange = order.indexOf(project.stage) >= order.indexOf(stage) && !project.hold && !options.workspace?.readOnly
    && readiness.allowed?.[reopen ? "reopen" : "ask"]?.allowed === true;
  const ask = part === "rules" && params.has("ask") ? neededFacts(readiness).filter(f => params.get("ask").split(",").includes(f)) : null;
  const draftKey = head => JSON.stringify(["amc.part", me.userId, id, part, head, ask]);
  const key = draftKey(project.headSeq);
  const state = { part, stage, name: project.name, project, readiness, options, ask, saved, values: saved, key, draftKey, mayChange, reopen,
    owner: isOwner(me), languages: navigator.languages, job: { ...earlier, job: answersFromPlan(prior).answers.job }, setup: earlier,
    providers: native?.providers, start: native?.start, scope: native?.scope, seen: [], history: [], edits: {}, back: false,
    plan: `./a4Project?project=${encodeURIComponent(id)}&stage=${stage}` };
  const questions = partQuestions(state);
  const filling = mayChange && questions.some(q => !complete(q, saved) && (!q.optional || ask));
  const start = { ...state, filling };
  if (mayChange) {
    try {
      const kept = JSON.parse(sessionStorage.getItem(key));
      if (kept) return { ...start, ...kept };
    } catch { /* The tab may not allow storage. */ }
  }
  return visit(start, filling ? nextOpen(start) : null, []);
}

function keep({ key, current, values, seen, edits, history, filling, busy, sent, stuck, fresh }) {
  const waiting = busy ? { words: refusal(null), sure: false } : stuck;
  try { sessionStorage.setItem(key, JSON.stringify({ current, values, seen, edits, history, filling, sent, stuck: waiting, fresh })); }
  catch { /* The page still has the draft. */ }
}
function draw(api, patch, focus = false) {
  api.draw({ hint: "", fresh: null, ...patch, pending: null });
  keep(api.state);
  if (focus) {
    const title = document.querySelector("main h1");
    title.tabIndex = -1;
    title.focus();
  }
}
function nextOpen(state) {
  return partQuestions(state).find(q => !state.seen.includes(q.id) && !complete(q, state.values))?.id ?? null;
}

function visit(state, current, history) {
  const q = partQuestions(state).find(item => item.id === current);
  if (!q || state.edits[current]) return { ...state, current, history, hint: "" };
  const value = state.values[current];
  const edit = { [current]: value ?? q.initial ?? (q.many ? [] : ""), text: "" };
  if (current === "modelAllowlist") {
    const route = liveRoute(state.setup.providers);
    for (const id of routes) edit[id] = state.values[id]?.join("\n") || route;
  }
  if (current === budgets[0]) edit[budgets[1]] = state.values[budgets[1]] ?? "";
  return { ...state, current, history, edits: { ...state.edits, [current]: edit }, hint: "" };
}

const change = (api, patch, paint = true) => {
  const { current, edits } = api.state;
  const next = { edits: { ...edits, [current]: { ...edits[current], ...patch } } };
  if (paint) draw(api, next);
  else { api.set(next); keep(api.state); }
};
const add = (items, word) => [...new Set([...items.filter(v => !["none", "unknown"].includes(v)), word])];
function pick(value, _button, api) {
  const { current, edits } = api.state, edit = edits[current], before = edit[current];
  if (current === budgets[0]) {
    const [requests, tokens] = value.split(",");
    return change(api, value === "own" ? { custom: true } : { custom: false, [current]: requests, [budgets[1]]: tokens });
  }
  if (current === "leaseScopes") return change(api, { leaseScopes: value.split(",") });
  if (current === "providers" && value.endsWith(":")) return readAis(api, value);
  if (!Array.isArray(before)) return change(api, { [current]: value });
  const next = before.includes(value) ? before.filter(v => v !== value) : value === "none" ? ["none"] : add(before, value);
  change(api, { [current]: next });
}

/** One press on a company or a program: AMC asks once which AIs it has and takes the first, until the person takes another. */
async function readAis(api, prefix) {
  const known = api.state.ais?.[prefix], put = list => api.set({ ais: { ...api.state.ais, [prefix]: list } });
  if (!known?.models) put(null);
  change(api, { providers: prefix + (otherAis(api.state, prefix)[0]?.id ?? "") });
  if (known?.models) return;
  put(await modelsOf(prefix.replace(/(?:-audio)?:$/, "")).catch(error => ({ why: plainErrorText(error) })));
  // Whoever chose something else or went on meanwhile keeps that.
  if (api.state.current !== "providers" || api.state.edits.providers.providers !== prefix) return;
  change(api, { providers: prefix + (otherAis(api.state, prefix)[0]?.id ?? "") });
}

function turn(index, _button, api) {
  const state = api.state;
  if (!state.mayChange || state.busy || state.stuck) return;
  const back = index === "back", history = back ? state.history.slice(0, -1) : [...state.history, state.current];
  const current = back ? state.history.at(-1) : partQuestions(state)[Number(index)]?.id;
  if (back && !state.filling) return draw(api, { current: null, values: state.saved, seen: [], edits: {}, history: [] }, true);
  draw(api, visit(state, current ?? null, history), true);
}

/** Everything on the paper is visible in its box, including the implied choice of AMC for tools. */
function answer(state, later) {
  const { current: id, edits, saved } = state, edit = edits[id];
  // A blank jurisdiction would silently use any markets carried from the Job.
  if (later) return { [id]: id === "jurisdictions" && saved.markets?.length ? ["unknown"] : null };
  const patch = { [id]: edit.text.trim() ? add(edit[id], edit.text.trim()) : edit[id] };
  if (id === "autonomy") {
    if (edit[id] === "act_with_approval") patch.path = "native";
    else {
      patch.tools = saved.tools ? null : undefined;
      if (state.values.autonomy === "act_with_approval") patch.path = saved.path;
    }
  }
  if (id === "modelAllowlist") for (const key of routes) patch[key] = edit[key].split("\n").map(v => v.trim()).filter(Boolean);
  if (id === budgets[0]) patch[budgets[1]] = edit[budgets[1]];
  if (id === "destinationRef") patch[id] = edit[id].trim();
  return patch;
}
function next(api, later = false) {
  const s = api.state, id = s.current;
  if (!s.mayChange || s.busy || s.stuck || !id) return;
  const patch = answer(s, later);
  const hint = !later && problem(s, id, patch);
  if (hint) return draw(api, { hint });
  const values = { ...s.values, ...patch }, edits = { ...s.edits };
  delete edits[id];
  let seen = [...new Set([...s.seen, id])];
  if (id === "autonomy") {
    const hidden = values.autonomy === "advise" ? "tools" : "path";
    delete edits[hidden];
    seen = seen.filter(v => v !== hidden);
  }
  const needTools = id === "autonomy" && values.autonomy === "act_with_approval" && (!values.tools?.length || s.values.autonomy !== values.autonomy);
  if (needTools) values.tools = [];
  const history = s.history.filter(key => !key || key !== (values.autonomy === "advise" ? "tools" : "path"));
  const state = { ...s, values, edits, seen, fresh: id, filling: s.filling || needTools };
  const current = state.filling ? nextOpen(state) : null;
  if (!state.filling && (state.reopen || state.project.step !== "asked")) {
    api.set({ pending: state });
    return confirm(api);
  }
  draw(api, visit(state, current, [...history, id]), true);
  if (!state.filling) return confirm(api);
  api.say("Answer kept.");
}

function confirm(api) {
  const { project, readiness, reopen, filling, saved } = api.state, answers = partAnswers(api.state.pending ?? api.state);
  if (!answers.length) return filling ? leave(api) : draw(api, { pending: null, current: null, seen: [], history: [], edits: {} });
  // Nothing is lost here, so nothing has to be confirmed.
  if (!reopen && (project.step === "asked" || planWaits(readiness))) return write(api);
  // After a rule or a file changed, an answer may go out as it is.
  const same = answers.every(({ questionId, value }) => JSON.stringify(value) === JSON.stringify(saved[questionId] ?? null));
  const [title, go, stay] = same ? ["Make a new version?", "Make a new version", "Not now"] : ["Change these answers?", "Save the change", "Keep it as it is"];
  inBox(api, title, html`<h2>${title}</h2><p>${reopen
    ? "This reopens a signed part. You will need to repeat the steps after it."
    : "This makes a new plan. Any open request ends and you ask for approval again."}</p>
    <form data-act="confirm-part">${reopen && html`<label class="m-field">Why does it change?<textarea id="part-reason" name="reason" maxlength="2000" required></textarea></label>`}
    <div class="actions"><button class="btn go" type="submit">${go}</button>${btn(stay, { act: "cancel-part", quiet: true })}</div></form>`);
}

function leave(api) {
  try { sessionStorage.removeItem(api.state.key); } catch { /* no storage */ }
  location.assign(api.state.plan);
}
async function write(api, reason = "") {
  const s = api.state;
  if (s.busy || !s.mayChange) return;
  const path = base(s.project.projectId), expectedHeadSeq = s.project.headSeq;
  const post = (suffix, body) => apiNativeRequest(path + suffix, { method: "POST", body, nativeCsrfToken: api.me.nativeCsrfToken });
  let sent = s.sent ?? { reopen: s.reopen && { clientRequestId: uuid(), expectedHeadSeq, reason, toStage: s.stage },
    body: { expectedHeadSeq, clientRequestId: uuid(), answers: partAnswers(s) } };
  if (!sent.body.answers.length) return;
  draw(api, { busy: true, sent, stuck: null });
  try {
    if (sent.reopen) {
      const { seq } = await post("/reopen", sent.reopen);
      sent = { body: { ...sent.body, expectedHeadSeq: seq } };
      try { sessionStorage.removeItem(s.key); } catch { /* no storage */ }
      api.set({ sent, key: s.draftKey(seq), reopen: false, project: { ...s.project, stage: s.stage, headSeq: seq } });
      keep(api.state);
    }
    const { seq } = await post(`/stages/${s.stage}/answers`, sent.body);
    // One press saves and writes the plan, as on the first page. If the writing fails, the plan page offers it again and says why.
    await post(`/stages/${s.stage}/understand`, { clientRequestId: uuid(), expectedHeadSeq: seq }).catch(() => {});
    leave(api);
  } catch (error) {
    const sure = surelyRefused(error, Boolean(s.stuck));
    draw(api, { busy: false, sent: sure ? null : sent, stuck: { sure, words: { ...refusal(error), repairs: refusalRepairs(error) } } });
  }
}

export const partActs = {
  turn, pick,
  route(value, button, api) {
    const key = button.closest("[data-routes]").dataset.routes;
    const field = document.getElementById("part-" + key);
    const lines = field.value.split("\n").map(v => v.trim()).filter(Boolean);
    field.value = field.defaultValue;
    change(api, { [key]: (lines.includes(value) ? lines.filter(v => v !== value) : [...lines, value]).join("\n") });
  },
  more(_v, _button, api) {
    const { current, edits } = api.state, edit = edits[current], text = edit.text.trim();
    if (!text) return;
    const field = document.getElementById("part-" + current);
    field.value = field.defaultValue;
    change(api, { [current]: add(edit[current], text), text: "" });
  },
  advise(_v, _button, api) {
    change(api, { tools: [] }, false);
    const s = api.state;
    draw(api, visit({ ...s, edits: { ...s.edits, autonomy: { autonomy: "advise", text: "" } } }, "autonomy", s.history), true);
  },
  later: (_v, _button, api) => next(api, true),
  next: (_v, _button, api) => next(api),
  write: (_v, _button, api) => api.state.sent ? write(api) : confirm(api),
  "confirm-part"(_v, form, api) {
    const reason = form.elements.reason?.value.trim() ?? "";
    if (api.state.reopen && !reason) return form.elements.reason.focus();
    api.shut();
    if (api.state.pending) api.set({ ...api.state.pending, current: null, pending: null });
    return write(api, reason);
  },
  "cancel-part"(_v, _button, api) {
    api.shut();
    if (!api.state.filling) draw(api, { pending: null, values: api.state.saved, seen: [], history: [], edits: {}, current: null });
  },
  unstick(_v, _button, api) {
    const s = api.state;
    draw(api, visit({ ...s, stuck: null }, s.seen.at(-1), s.history.slice(0, -1)), true);
  },
  leave: (_v, _button, api) => leave(api)
};

export function mountPart(main, api) {
  const input = ({ target }) => {
    if (!target.dataset.part) return;
    const value = target.dataset.prefix ? target.dataset.prefix + target.value.trim() : target.value;
    const key = target.dataset.part;
    change(api, { [key]: value }, false);
    if (routes.includes(key)) fill(main.querySelector(`[data-routes="${key}"]`), routePills(key, value, api.state.setup));
  };
  const enter = event => {
    const act = event.target.dataset.enter;
    if (act && event.key === "Enter" && !event.isComposing) {
      event.preventDefault();
      main.querySelector(`button[data-act="${act}"]`)?.click();
    }
  };
  main.addEventListener("input", input);
  main.addEventListener("keydown", enter);
  return () => { main.removeEventListener("input", input); main.removeEventListener("keydown", enter); };
}
