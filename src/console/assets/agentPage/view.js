import { html } from "../look/html.js";
import { btn, cmd, face } from "../look/kit.js";
import { ico } from "../look/icons.js";
import { agentHead } from "../look/parts/agentHead.js";
import { dial, QUARTERS } from "../look/parts/dial.js";
import { clock, owner, planUrl } from "../home/facts.js";
import { blocked, noRules, notices, summary, update } from "../home/common.js";
import { workLink } from "../home/routes.js";
import { lanes } from "../home/view.js";
import { answeredBy, endWarning } from "../chat/aiFacts.js";
import { plainCode } from "../plainError.js";
import { ASKS, toolsInWords } from "../a4Choices.js";
import { answer, nextStep, runButton, scoreUrl, selected } from "./facts.js";
import { ownKeys } from "./keys.js";
import { aiWords } from "../make/needs.js";
import { details } from "./details.js";
import { nightTests } from "./nightTests.js";
import { scoreLimits } from "./scoreLimits.js";
import { coverageFor } from "./scoreFacts.js";

export function scoreControl(s, a, go = false) {
  const reason = runButton(s, a);
  return reason ? html`<p class="soft">${reason}</p>` :
    html`<button class="btn${go ? " go" : ""}" id="agentRunScore" type="button" data-act="runScore"
    ${s.writing && html`disabled`}>Run the full score</button>`;
}

function seats(q) {
  if (!q) return "";
  const names = Array.isArray(q.canDecide) ? q.canDecide : [];
  return html`<ul class="a-seats">${Number.isInteger(q.canDecide) && html`<li>${q.canDecide} can still decide</li>`}${q.decided?.map(d => html`<li>${face(d.username)}${d.username} · ${d.decision} · ${clock(d.ts)}</li>`)}
    ${names.map(n => html`<li>${face(n)}${n} can still decide</li>`)}</ul>`;
}

function gauge(a, s) {
  const read = (area, what, text) => html`<p class="gauge-r gauge-${area}"><strong>${what}</strong><span>${text}</span></p>`;
  const since = s.counts?.complete && a.live;
  const trials = s.trials?.items;
  const done = a.done !== null && !a.watched;
  const cost = s.usage?.known && s.usage.agent?.find(b => b.key === a.agentId);
  return html`<div class="gauge">
    ${done ? read("stage", `${a.done} of 32`, "steps are done") : read("stage", a.field, "Agent")}
    ${since ? read("runs", s.counts.sessions, "runs since the recorded launch") : a.watched && a.watchedRuns > 0
      ? read("runs", a.watchedRuns, a.watchedRuns === 1 ? "run reported" : "runs reported") : Number.isFinite(a.lastSeenTs) && read("runs", a.last, "Record time")}
    <div class="gauge-d" data-lamp="1.5">${done ? dial({ id: "gauge", done: a.done, wait: a.pending && a.done < 32 ? [a.done] : [],
      look: a.stopped ? "stopped" : "", labels: true, size: 420, title: `${a.done} of 32 steps done. ${a.say}` }) : ico(a.watched ? "eye" : "agents", 148)}</div>
    ${trials?.length ? read("model", `${trials.filter(t => t.status === "passed").length} of ${trials.length}`, "recorded test runs passed")
      : a.lastModel && read("model", a.lastModel, "Last model")}
    ${cost?.requests > 0 && Number.isFinite(cost.usd) && read("cost", a.price, "AI this month · estimate")}</div>`;
}

function whole(a) {
  if (a.done === null) return "";
  return html`<section><h2>The whole way</h2><ol class="way">${QUARTERS.map((name, i) => {
    const done = Math.max(0, Math.min(8, a.done - i * 8));
    const here = Math.floor(a.done / 8) === i;
    return html`<li class="${here ? "way-here" : ""}"><header><strong>${name}</strong>
    <span class="small soft">${done === 8 ? "Done" : here ? a.here && i === 3 ? "Needs a server" : `Step ${done + 1} of 8` : "Later"}</span></header>
    <div class="way-t" aria-hidden="true">${Array.from({ length: 8 }, (_, j) =>
      html`<i class="${j < done ? "done" : here && j === done ? "next" : ""}"></i>`)}</div></li>`;
  })}</ol></section>`;
}

function rules(a, s) {
  const labels = { runs: "On its own", "asks a person": "Asks first", blocked: "Blocked now", "dry run": "Only simulated" };
  const hidden = a.stopped || !s.kill || s.kill.active || !a.freeze || a.freeze.active;
  // The tools that its finished Setup names. Then only the kinds of steps count that one of them takes.
  const own = s.rules?.planned, outcomes = own ? s.rules.outcomes.filter(r => r.tools.some(tool => own.includes(tool))) : s.rules?.outcomes;
  const ofSetup = own && html`<p>${own.length ? `Its Setup gives it these tools and no other: ${toolsInWords(own)}. ${ASKS}` : "Its Setup gives it no tools. It gives advice only."}</p>`;
  return html`<div class="a-may"><h2>What it may do</h2>
    ${hidden ? html`<p>Check the stops before reading the rules.</p>` :
      !s.rules ? noRules(s, s.rules === null ? "AMC could not read the rules." : "Reading the rules…") :
      s.rules.policy === "untrusted" ? html`<p>AMC cannot check the signed rules.</p>` :
      s.rules.policy === "not configured" ? html`<p>No signed action rules. Tool limits and approvals still apply.</p>` :
      html`${ofSetup}<dl>${Object.entries(labels).map(([key, label]) => {
        const rows = outcomes.filter(r => r.outcome === key);
        return rows.length > 0 && html`<div><dt>${label}</dt><dd>${rows.map(r => html`<span>${plainCode(r.actionClass)}</span>`)}</dd></div>`;
      })}</dl>`}
    ${btn("Open the rules", { to: workLink("agent-rules", a.agentId) })}</div>`;
}

function works(a, s) {
  const ai = answer(s.assemble, "providers");
  const name = a.project ? ai || (s.revisions && s.assemble !== null ? "No AI chosen yet" : "Choice unknown") : a.lastModel;
  const maker = a.project?.members?.find(m => m.principalKey === a.project.createdByKey)?.username;
  const last = { provider: a.lastProvider, model: a.lastModel, answered: a.lastAnswered, ends: a.lastModelEnds };
  return html`<div class="a-with"><h2>What it works with</h2>
    ${name && html`<div class="a-plate pane"><span>${a.project ? "Chosen for the build" : "Last model"}</span>
    <strong>${name === "stub" ? "Made-up answers. No AI ran." : a.project && ai ? aiWords(ai) : name}</strong>
    ${last.ends && html`<p>${ico("alert", 18)} ${endWarning(last)}</p>`}
    ${last.provider && last.answered !== undefined && html`<p class="pro">Last answer. ${answeredBy(last)}</p>`}
    ${maker && html`<span>Built by ${maker}</span>`}
    ${a.project && html`<p>Changing the AI in Setup can require new approvals.</p>${btn("Open the plan", { to: planUrl(a.project) })}`}</div>`}
    <div class="actions">${btn("See every part", { to: "./harness?agent=" + encodeURIComponent(a.agentId) })}
    ${btn("Open connections", { to: "./integrations" })}</div></div>`;
}

function overview(a, s) {
  const [title, text, label, to, inner] = nextStep(a, s);
  const today = s.today?.agents?.find(r => r.agentId === a.agentId);
  return html`<div class="a-hero"><section class="pane a-next"><p class="soft">Next step</p><h2>${title}</h2>${text && html`<p>${text}</p>`}${inner && html`<p class="pro tiny">${inner}</p>`}
    ${a.hooks?.map(h => h.piNotice && html`<p>${h.piNotice}</p>`)}
    ${a.limit?.ok === false && html`<div>${(s.limits?.reasons || a.limit.reasons)?.map(reason => html`<p>${reason}</p>`)}
      ${s.limits?.usage?.daily && html`<p>Today · ${s.limits.usage.daily.llmRequests} AI calls · ${s.limits.usage.daily.llmTokens} tokens</p>`}</div>`}
    ${seats(a.pending)}<div class="actions">${btn(label, { to, go: true, cls: "big" })}
    ${a.mayLift && btn("Let it work again", { act: "restart" })}</div>
    ${s.freeze === null && html`<p>AMC cannot check this agent’s stops. Look again before changing anything.</p>`}</section>
    ${gauge(a, s)}</div>
    ${a.watched ? html`<section><h2>${a.hooks.map(h => h.provider).join(", ")}</h2>
      <p>AMC cannot stop this program.</p>
      <p>AMC keeps the tool name and, for a command, the program name. It also keeps the time, a fingerprint and the model when reported. These records leave out your prompts, the rest of the command and your text.</p></section>` : whole(a)}
    ${today && html`<section><h2>Its day</h2>${lanes(s, [{ ...today, name: a.name, say: a.say }], () => workLink("agent-runs", a.agentId))}</section>`}
    ${!a.watched && html`<section class="a-two">${rules(a, s)}${works(a, s)}</section>`}`;
}

export function view(s) {
  const problem = blocked(s, "Agent");
  if (problem) return problem;
  const a = selected(s);
  if (a.unknown) return html`<h1>${s.projects ? "AMC does not know an agent with this name." : "AMC could not find this agent."}</h1>
    ${notices(s)}${btn("All agents", { to: "./fleet", go: true })}`;
  const coverage = coverageFor(s.assessment);
  return html`<div class="a-over ${s.offline ? "stale" : ""}" id="app">${notices(s)}${agentHead("agent", s, a)}
    ${overview(a, s)}<section class="agent-card a-known"><h2>Its score</h2>${summary(s)}
    ${coverage && html`<p>AMC has a record for ${coverage.matched} of ${coverage.total} questions.</p>`}
    <div class="actions">${btn("Open the score", { to: scoreUrl(a.agentId) })}${!a.watched && scoreControl(s, a)}</div></section>
    ${!a.watched && ownKeys(s, a)}
    ${nightTests(s, a)}${scoreLimits(s, a)}${details(s, a)}
    ${!a.watched && !s.offline && html`<details id="agentTools"><summary>Agent state and local presets</summary><div id="lifecyclePanel"></div></details>`}
    ${a.watched && cmd(`amc evidence export --agent ${s.id} --format csv --out ${s.id}.csv`, "Export the records")}
    ${owner(s.me) && a.mayStop && cmd(`amc fleet status --freeze ${s.id} --reason "This is a test"`, "Stop changes by this agent")}
    ${a.mayLift && cmd(`amc freeze lift --agent ${s.id} --incident ${a.stopIds[0]} --reason "What you found"`, "Lift a stop")}
    ${update(s)}</div>`;
}
