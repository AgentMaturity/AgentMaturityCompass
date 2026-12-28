import { html } from "../look/html.js";
import { unavailable } from "../look/parts/aiRules.js";
import { btn } from "../look/kit.js";
import { STAGE_SHORT } from "../a4Plain.js";
import { missingToolMessage } from "../a4Choices.js";
import { isAnswered } from "./answers.js";
import { backTo, folder, lead, pill, row, sayWhy, stuck, writing } from "./briefView.js";
import { budgets, liveRoute, otherAis, papers, partQuestions, routes } from "./partQuestions.js";
import { named } from "./needs.js";

const input = (id, label, value, type = "text", prefix = "") => html`<label class="m-field">${label}
  <input id="part-${id}-${prefix}" name="${id}" type="${type}" value="${value}" data-part="${id}" data-prefix="${prefix}" data-enter="next"
    autocomplete="off" spellcheck="false"${type === "number" && html` min="1" max="999999999"`}></label>`;
const more = (id, text) => html`<div class="m-more"><input id="part-${id}" name="${id}" value="${text}" data-part="text"
  aria-label="Add your own answer" placeholder="Add your own answer" data-enter="more" maxlength="${id === "modelAllowlist" ? 128 : 2000}">${btn("Add", { act: "more" })}</div>`;

/** A program of which AMC knows no list: the person writes the name of the model. */
const byName = (q, value) => q.choices.some(c => c.value === value && !value.endsWith(":")) ? undefined : q.choices.find(c => c.value.endsWith(":") && value.startsWith(c.value));

function choices(q, edit) {
  const { id } = q, v = edit[id];
  const pair = budgets.map(key => edit[key]).join(",");
  const preset = q.choices.some(c => c.value === pair);
  const limit = edit.custom || !preset && (v || edit[budgets[1]]) ? "own" : pair;
  const value = id === "leaseScopes" ? v.join(",") : id === budgets[0] ? limit : v;
  const on = c => Array.isArray(value) ? value.includes(c.value) : id === "providers" && c.value.endsWith(":") ? c === byName(q, value) : value === c.value;
  const option = c => pill("pick", c.value, html`${c.label}${c.detail && html`<small>${c.detail}</small>`}`, on(c));
  const group = items => html`<div class="pills" role="group" aria-label="${q.ask}">${items.map(option)}</div>`;
  const fold = (label, items) => html`<details class="m-fold" id="more-${id}"${items.some(on) && html` open`}><summary>${label}</summary>${group(items)}</details>`;
  const extra = Array.isArray(v) && id !== "leaseScopes" ? v.filter(t => t !== "unknown" && !q.choices.some(c => c.value === t)) : [];
  if (id === "path") return html`${group(q.choices.filter(c => c.value === "native"))}${fold("A program of my own", q.choices.filter(c => c.value !== "native"))}`;
  if (id === "useCases" && q.choices.length) return html`${group(q.choices.slice(0, q.top))}
    ${q.choices.length > q.top + 1 && fold("More kinds of work", q.choices.slice(q.top, -1))}${group(q.choices.slice(-1))}`;
  return html`${group([...q.choices, ...extra.map(t => ({ value: t, label: t }))])}${
    id === budgets[0] && value === "own" && (edit.custom || v || edit[budgets[1]]) && html`${input(id, "Requests", v, "number")}${input(budgets[1], "Tokens", edit[budgets[1]], "number")}`}`;
}

export function routePills(key, text, setup) {
  const lines = text.split("\n").map(v => v.trim()).filter(Boolean);
  const choices = new Set([...lines, liveRoute(setup.providers)].filter(Boolean));
  return html`${[...choices].map(r => pill("route", r, (key === "stagingRoutes" ? "While you test: " : "When it is live: ") + r, lines.includes(r)))}`;
}

/** The AIs of the company or program that is chosen. Where AMC has no list, the person writes the name. */
function oneOf(s, prefix, name) {
  const house = named(prefix.slice(0, -1)), list = s.ais?.[prefix], others = otherAis(s, prefix);
  if (others.some(({ id }) => id === name)) return html`<label class="m-field">Which AI of ${house}?
    <select id="part-providers-${prefix}" name="providers" data-part="providers" data-prefix="${prefix}">${
      others.map(ai => html`<option value="${ai.id}"${ai.id === name && html` selected`}>${ai.name || ai.id}</option>`)}</select></label>`;
  if (list === null) return html`<p role="status">AMC asks ${house} which AIs it has.</p>`;
  return html`${list && !others.length && html`<p>${list.why ?? `AMC found no other AI of ${house}. You can write the name of one.`}</p>`}${input("providers", "Model name", name, "text", prefix)}`;
}

function otherFields(s, q, edit) {
  const id = q.id, value = edit[id];
  if (id === "autonomy" && value) return value === "advise" ? s.saved.tools?.length && html`<p>This removes the saved tools.</p>`
    : html`<p>Tools work only with AMC on this computer.</p>${pill("pick", value, "AMC, on this computer", true)}`;
  if (id === "tools") return q.choices.length ? html`<p>${missingToolMessage(value)}</p>`
    : html`<p>${s.scope ? "This workspace has no approved tools yet." : "AMC could not read the tool list."}</p>
      <div class="actions">${btn("It only answers", { act: "advise", go: true })}${s.owner && btn("Open Rules", { to: "./agent-rules?agent=" + encodeURIComponent(s.project.agentId), quiet: true })}</div>`;
  if (q.optional && !q.choices.length) return html`<p>AMC could not find choices for this question. Leave it open and check the full form.</p>`;
  if (id === "providers") {
    const prefix = byName(q, value)?.value;
    return html`${s.providers && unavailable(s)}${prefix && oneOf(s, prefix, value.slice(prefix.length))}
      ${!s.providers ? html`<p>AMC could not read the list of AIs.</p>` : !q.initial && !s.providers.some(p => p.credential?.configured || p.local && (p.models ?? s.ais?.[p.id + ":"]?.models)?.length && p.id !== "ondevice") &&
        html`<p>No AI is connected yet. ${btn("Connect one", { to: "./connect", quiet: true })}</p>`}`;
  }
  if (id === "modelAllowlist") return html`${s.setup.providers === "stub" && html`<p>The practice AI has no route. Enter a real model and both routes here.</p>`}
    ${routes.map((key, i) => html`<label class="m-field">${i ? "Live routes" : "Test routes"} (one per line)
      <textarea rows="1" id="part-${key}" name="${key}" data-part="${key}">${edit[key]}</textarea></label>
      <div class="pills" data-routes="${key}">${routePills(key, edit[key], s.setup)}</div>`)}`;
  return "";
}

function box(s, q, qs) {
  const edit = s.edits[q.id];
  const noTools = q.id === "tools" && !q.choices.length;
  return html`<div class="pane m-ask">${q.id === "destinationRef" ? input(q.id, "Host name and port", edit[q.id]) : choices(q, edit)}
    ${q.add && more(q.id, edit.text)}${otherFields(s, q, edit)}${sayWhy(s)}
    ${noTools ? s.history.length > 0 && btn("Back", { act: "turn", val: "back", quiet: true }) : row(s, qs)}</div>`;
}

const summary = (s, qs) => html`<dl class="m-rows">${qs.map(q => html`<dt>${q.short}</dt><dd dir="auto">${s.answers[q.id] || "Not known yet"}</dd>`)}</dl>`;
/** The papers show every answer. The whole text of a long one is one press away, so the next step stays in sight. */
function finish(s, qs) {
  return html`<div class="pane m-ask">${s.filling && s.mayChange ? html`<p>Nothing runs yet. AMC writes the plan from these answers.</p>` : summary(s, qs)}
    <div class="actions">${s.filling ? html`${s.back && btn("Back", { act: "turn", val: "back", quiet: true })}${btn("Write the plan", { act: "write", go: true })}`
      : btn("Back to the plan", { to: s.plan, go: true })}</div>
    ${s.filling && s.mayChange && html`<details class="m-fold" id="part-all"><summary>Read the answers in full</summary><div>${summary(s, qs)}</div></details>`}
    ${s.mayChange && btn("More answers (optional)", { to: s.plan + "&card=conversation", quiet: true })}</div>`;
}

export function renderPart(state) {
  const qs = partQuestions(state), at = qs.findIndex(q => q.id === state.current), q = qs[at];
  const s = { ...state, at, back: state.history.length > 0, fresh: qs.findIndex(item => item.id === state.fresh),
    answers: { ...papers(state), later: state.filling ? state.seen : qs.map(item => item.id) } };
  const title = STAGE_SHORT[s.stage];
  const heading = !s.mayChange ? lead(title, "These are the answers.", "You can read them here. You cannot change them now. The plan says what comes next.")
    : !qs.length ? lead(title, "Those questions are no longer open.", "Return to the plan to see what it needs.")
      : q ? lead(`${title} · Question ${at + 1} of ${qs.length}.`, q.ask, q.help)
        : s.filling ? qs.every(item => isAnswered(s.answers, item.id)) ? lead(title, "That is all AMC needs.", "Check your answers. Press a paper to change it.")
          : lead(title, "AMC can go on with this.", "It asks again if a rule needs the rest. Press a paper to change it.")
          : lead("These are your answers.", "Do you want to change one?", "Press a paper to change it.");
  return html`${backTo(s.plan, "The plan")}<div class="m-brief m-part"><div>${heading}${
    s.busy ? writing(s) : s.stuck ? stuck(s) : q ? box(s, q, qs) : finish(s, qs)}</div>
    ${qs.length > 0 && folder({ ...s, mayChange: s.mayChange && !s.busy && !s.stuck }, qs)}</div>`;
}
