import { html } from "../look/html.js";
import { btn, cmd } from "../look/kit.js";
import { read } from "../home/read.js";
import { planUrl, stamp } from "../home/facts.js";
import { family } from "../self/policy.js";
import { stillHere } from "../self/reads.js";
import { tab, update } from "./agent.js";
import { action, boardRows, version } from "./facts.js";
import { get, projectPath, enc, role, send, problem, submit } from "./common.js";

export const title = "Rules";
const ownPath = "/api/v1/policy/agent-rules";
const ROAD = {
  own: html`<svg class="w-ship" width="72" height="60" viewBox="0 0 72 60"><path d="M0 0 72 30 16 30Z" fill="var(--ink)"/><path d="M72 30 0 60 16 30Z" fill="var(--mark-2)"/></svg>`,
  ask: html`<svg class="w-gate" viewBox="0 0 92 156"><g stroke="var(--lume-hi)" stroke-width="1.6"><path fill="var(--on-lume)" d="M68 4 80 9V145L68 150Z"/><path fill="var(--lume)" d="M6 22 68 4V150L6 134Z"/></g><path fill="var(--lume-hi)" opacity=".4" d="M6 58 68 20V52L6 90Z"/><path stroke="var(--on-lume)" stroke-width="5" stroke-linecap="round" d="M54 72V90"/></svg>`,
  never: html`<svg class="w-wall" viewBox="0 0 92 156"><path class="w-e" d="M66 2 90 10V146L66 154Z"/><path class="w-f" d="M4 20 66 2V154L4 136Z"/><path class="w-s" d="M4 56 46 8M4 92 66 22M4 128 66 58M20 141 66 94M46 148 66 130"/></svg>`
};

function control(s, kind, prefix) {
  const group = family(s.controls, prefix + "-policy");
  return group?.integrity === "trusted" && group.controls?.find(r => r.controlId === prefix + ":" + kind);
}
function rule(s,r) {
  const votes = control(s,r.actionClass,"approval")?.approval;
  const policy = control(s,r.actionClass,"action");
  return html`<li><strong>${r.name}</strong><p>${r.words}</p>
    ${r.peopleNeeded != null && r.peopleHere != null && html`<p>${r.peopleNeeded} needed · ${r.peopleHere} here</p>`}
    ${r.lane === "ask" && votes && html`<p>${votes.required} needed · ${votes.ttlMinutes} minutes · ${votes.rolesAllowed.join(", ")}</p>`}
    <details><summary>Show the reasons</summary>${r.reasons?.map(reason => html`<p>${reason}</p>`)}
    <div class="pro"><code>${r.actionClass}</code> · ${r.outcome} · ${r.afterYes}
    <p>${r.tools?.join(", ")}</p>${policy?.when?.map(text => html`<p>${text}</p>`)}</div></details></li>`;
}

function board(s,a) {
  const rules = s.rules;
  if (!rules || rules.agentId !== s.id || !Array.isArray(rules.outcomes)) return html`<p>AMC could not read these rules.</p>`;
  if (rules.policy !== "signed") return html`<p>${rules.policy === "not configured" ?
    "This workspace has no signed rules." : "AMC could not check the rules. Ask an owner to look."}</p>`;
  const rows = boardRows(rules);
  if (s.kill?.active || a.stopped || s.freeze?.active !== false || !s.kill) return html`<p>The lanes come back when AMC can confirm work is open again.</p>
    <ul>${rows.map(r => rule(s,r))}</ul>`;
  const list = lane => rows.filter(r => r.lane === lane).map(r => rule(s,r));
  return html`<section class="r-stage"><div class="w-board pane">
    ${[["own","On its own"],["ask","Asks first"],["never","Blocked now"]].map(([k,label]) =>
      html`<section class="w-lane w-${k}"><div class="w-way" aria-hidden="true" ${k === "ask" && html`data-lamp="2.2"`}>${ROAD[k]}</div>
      <h2>${label}</h2><ul>${list(k).length ? list(k) : html`<li class="soft">Nothing here.</li>`}</ul></section>`)}</div>
    ${list("dry").length > 0 && html`<section class="card"><h2>Dry run</h2><p>AMC only writes down what would happen. Nothing changes.</p><ul>${list("dry")}</ul></section>`}
    <ul>${list("unknown")}</ul></section>`;
}

function plan(s,p) {
  if (!p) return "";
  const gates = s.gates?.gates?.filter(g => g.revisionNo === p.revisionNo);
  return html`<section class="card"><h2>The plan · Version ${p.revisionNo}</h2>
    ${!gates && html`<p>AMC could not check the decisions.</p>`}
    ${gates?.map(g => html`<p>${stamp(g.ts)} · ${g.status === "PENDING" ? "Waiting for a decision" : g.status.replaceAll("_"," ").toLowerCase()}
      ${g.quorum && html` · ${g.quorum.approvals} of ${g.quorum.required} approvals`}</p>
      ${g.status === "PENDING" && g.excludedKeys?.includes("LOCAL_USER:" + s.me.userId) && html`<p>Somebody else must say yes.</p>`}
      ${g.decisions?.map(d => html`<p>${d.username} · ${d.decision} · ${stamp(d.ts)} · ${d.reason}</p>`)}`)}
    <p>If somebody answers again, AMC starts a new version and the open request ends.</p>
    ${btn("Open the plan", { to: planUrl(p) })}</section>`;
}

function edit(s) {
  const own = s.own;
  if (!own || own.agentId !== s.id || !own.kinds?.length) return "";
  return html`<details id="own"><summary>Rules for this agent</summary><p>${own.sentence} ${own.savedBy}</p>
    ${own.kinds.map(k => html`<p>${action(k.actionClass)} · House · ${k.house} · This agent · ${k.agent}</p>`)}
    ${role(s,"OWNER") && s.kill?.active === false && s.freeze?.active === false ? html`<form data-act="reviewRules">
    ${own.kinds.map(({actionClass:k}) => html`<label for="kind-${k}">${action(k)}</label>
      <select id="kind-${k}" name="${k}">${[["","Keep the house rule"],["ASK_FIRST","Asks first"],["NEVER","Never"]]
        .map(([v,w]) => html`<option value="${v}" ${v === (own.actions?.[k] ?? "") && html`selected`}>${w}</option>`)}</select>
      ${k !== "READ_ONLY" && html`<label for="limit-${k}">Daily limit for ${action(k)}</label>
        <input id="limit-${k}" name="limit-${k}" type="number" min="1" value="${own.dailyLimits?.[k]}">`}`)}
      <label for="folder">Folder inside this workspace</label><input id="folder" name="folder" value="${own.folder}">
      ${submit("Review changes")}</form>` : html`<p>Only an owner can change these rules while work is open.</p>`}</details>`;
}

export function view(s) {
  return tab(s,title,a => {
    if (a.watched) return html`<h1>AMC only watches ${a.name}.</h1><p>AMC cannot stop this program.</p>
      ${role(s,"OWNER","OPERATOR") && btn("Build a new agent", { to:"./a4?new=1", go:true })}`;
    const pending = s.gates?.gates?.some(g => g.status === "PENDING");
    return html`<div class="r-lead"><header class="lede"><h1>${version(s,a.project)}</h1>
      <p>What the agent may do here. Stops and limits can change the answer.</p></header>
      ${pending ? btn("Read the request and decide", { to: planUrl(a.project), go:true }) :
        btn("House rules", { to:"./house-rules", go:true })}</div>
      ${!a.registered && !a.project && html`<p>AMC could not confirm this agent. These results alone do not show it exists.</p>`}
      ${a.project && html`<h2>House rules</h2>`}${board(s,a)}
      <p>House rules hold for every agent that works through AMC. An agent can have stricter rules.</p>
      ${s.controls === null && html`<p>AMC could not check the approval rules.</p>`}
      ${edit(s)}${plan(s,a.project)}
      <section class="pro"><h2>The rule in this workspace</h2>
      <p>To make AMC ask, an owner adds executeOnApproval: true. A sending tool also needs allowExecute: true and requireExecTicket: false. Stops, limits and sensitive actions still apply.</p>
      ${cmd("amc policy test policy-fixtures.yaml","Try the rules on written cases")}
      ${cmd("amc fix-signatures","Sign the files again after checking changes")}
      ${btn("What needs a yes", { to:"./governor" })}
      ${role(s,"OWNER","OPERATOR","AUDITOR","VIEWER") && btn("What AMC tells an agent", { to:"./northstar" })}</section>`;
  });
}

export async function more(api,a) {
  const s = api.state;
  const controls = await get("/api/v1/policy/controls").catch(() => null);
  const patch = { controls };
  if (a.project) {
    Object.assign(patch, await read("gates",s));
    if (a.live) patch.releases = await get(projectPath(a.project) + "/releases").catch(() => null);
  }
  if (s.rules?.agentRules && !a.watched) patch.own = await get(ownPath + "?agentId=" + enc(s.id)).catch(() => null);
  update(api,patch);
}

export const acts = {
  reviewRules(_,form,api) {
    const s = api.state, own = s.own, data = new FormData(form);
    if (!role(s,"OWNER") || !own || own.agentId !== s.id || s.kill?.active !== false || s.freeze?.active !== false) return;
    const body = { agentId:s.id, actions:{}, dailyLimits:{}, folder:data.get("folder") || null, expected:own.digest };
    const words = own.kinds.map(({actionClass:k}) => {
      if (data.get(k)) body.actions[k] = data.get(k);
      if (data.get("limit-"+k)) body.dailyLimits[k] = Number(data.get("limit-"+k));
      return html`<p>${action(k)} · ${body.actions[k] || "House rule"} · ${body.dailyLimits[k] || "House limit"}</p>`;
    });
    api.set({ reviewed:body });
    api.ask("Save these rules for " + s.id + "?", "This replaces the agent’s list. House rules still apply.",
      html`${words}<p>Folder · ${body.folder || "No extra restriction"}</p>${btn("Save the rules",{act:"saveRules"})}${btn("Cancel",{act:"amc-shut"})}`);
  },
  async saveRules(_,__,api) {
    const body = api.state.reviewed;
    if (!body || !role(api.state,"OWNER") || api.state.kill?.active !== false ||
        api.state.freeze?.active !== false || !await stillHere(api)) return;
    api.set({ reviewed:null });
    api.shut();
    try {
      await send(api,ownPath,body);
      location.reload();
    } catch(e) { api.draw({ message:e.code === "RULES_CHANGED" ? "It changed while you were reading. Open it again." : problem(e) }); }
  }
};
