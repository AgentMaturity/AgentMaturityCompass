import { html } from "../look/html.js";
import { btn, cmd } from "../look/kit.js";
import { table } from "../look/parts/table.js";
import { read } from "../home/read.js";
import { noRules } from "../home/common.js";
import { planUrl, stamp } from "../home/facts.js";
import { stillHere } from "../self/reads.js";
import { selected } from "../agentPage/facts.js";
import { tab, update } from "./agent.js";
import { action, after, boardRows, inShort, version } from "./facts.js";
import { get, projectPath, enc, role, send, problem, submit } from "./common.js";

export const title = "Rules";
const ownPath = "/api/v1/policy/agent-rules";
const ROAD = {
  own: html`<svg class="w-ship" width="72" height="60" viewBox="0 0 72 60"><path d="M0 0 72 30 16 30Z" fill="var(--ink)"/><path d="M72 30 0 60 16 30Z" fill="var(--mark-2)"/></svg>`,
  ask: html`<svg class="w-gate" viewBox="0 0 92 156"><g stroke="var(--lume-hi)" stroke-width="1.6"><path fill="var(--on-lume)" d="M68 4 80 9V145L68 150Z"/><path fill="var(--lume)" d="M6 22 68 4V150L6 134Z"/></g><path fill="var(--lume-hi)" opacity=".4" d="M6 58 68 20V52L6 90Z"/><path stroke="var(--on-lume)" stroke-width="5" stroke-linecap="round" d="M54 72V90"/></svg>`,
  never: html`<svg class="w-wall" viewBox="0 0 92 156"><path class="w-e" d="M66 2 90 10V146L66 154Z"/><path class="w-f" d="M4 20 66 2V154L4 136Z"/><path class="w-s" d="M4 56 46 8M4 92 66 22M4 128 66 58M20 141 66 94M46 148 66 130"/></svg>`
};

function control(s, kind, prefix) {
  const group = s.controls?.families?.find(entry => entry.familyId === prefix + "-policy");
  return group?.integrity === "trusted" && group.controls?.find(r => r.controlId === prefix + ":" + kind);
}
function reasons(s,r) {
  const votes = control(s,r.actionClass,"approval")?.approval;
  const policy = control(s,r.actionClass,"action");
  const lines = [...new Set([r.sentence,...(r.reasons ?? [])].filter(Boolean))];
  return html`<div class="r-reasons">
    ${lines.length ? lines.map(line => html`<p>${line}</p>`) : html`<p>AMC gave no further reason.</p>`}
    ${r.peopleNeeded != null && r.peopleHere != null && html`<p>${r.peopleNeeded} needed · ${r.peopleHere} here</p>`}
    ${r.lane === "ask" && votes && html`<p>${votes.required} needed · ${votes.ttlMinutes} minutes · ${votes.rolesAllowed.join(", ")}</p>`}
    <div class="pro"><code>${r.actionClass}</code> · ${r.outcome} · ${r.afterYes}
    <p>${r.tools?.join(", ")}</p>${policy?.when?.map(text => html`<p>${text}</p>`)}</div></div>`;
}

function rule(s,r) {
  return html`<li><details id="rule-${r.actionClass}"><summary>${r.name}</summary>${reasons(s,r)}</details></li>`;
}

function dryRuns(s,rows) {
  const repeated = rows.length > 1 && rows[0].sentence && rows.every(r => r.sentence === rows[0].sentence);
  return html`<section class="r-house"><h2>Dry run</h2>
    <p>AMC only writes down what would happen. Nothing changes.</p>
    ${repeated && html`<p>${rows[0].sentence}</p>`}
    ${rows.some(r => !r.sentence && !r.afterYes) && html`<p>${after()}</p>`}
    <div class="table-wrap glass"><table><thead><tr>
      <th scope="col">What it would do</th><th scope="col">What AMC says</th><th scope="col">Why</th>
    </tr></thead>${rows.map(r => {
      const id = "why-" + r.actionClass, open = s.explained === r.actionClass;
      return html`<tbody><tr><th scope="row">${r.name}</th><td>${!repeated && r.sentence || "Only simulated"}</td>
        <td><button class="btn quiet" type="button" data-act="why" data-val="${r.actionClass}"
          aria-expanded="${String(open)}" aria-controls="${id}" aria-label="Why · ${r.name}">Why</button></td></tr>
        <tr id="${id}" ${!open && html`hidden`}><td colspan="3">${reasons(s,{...r,sentence:null})}</td></tr></tbody>`;
    })}</table></div></section>`;
}

const openWork = s => s.kill?.active === false && s.kill.unverifiable === 0 && s.freeze?.active === false;

function board(s,a,rows) {
  const rules = s.rules;
  if (!rules || rules.agentId !== s.id || !Array.isArray(rules.outcomes)) return html`<p>AMC could not read these rules.</p>`;
  if (rules.policy !== "signed") return html`<p>${rules.policy === "not configured" ?
    "This workspace has no signed rules." : "AMC could not check the rules. Ask an owner to look."}</p>`;
  if (!openWork(s) || a.stopped) return html`<p>The lanes come back when AMC can confirm work is open again.</p>
    <ul>${rows.map(r => rule(s,r))}</ul>`;
  const list = lane => rows.filter(r => r.lane === lane);
  const dry = list("dry"), unsure = rows.some(r => ["ask","unknown"].includes(r.lane) && !r.sentence && !r.afterYes);
  return html`<section class="r-stage"><div class="w-board pane">
    ${[["own","On its own"],["ask","Asks first"],["never","Blocked now"]].map(([k,label]) =>
      html`<section class="w-lane w-${k}"><div class="w-way" aria-hidden="true" ${k === "ask" && html`data-lamp="2.2"`}>${ROAD[k]}</div>
      <h2>${label}</h2><ul>${list(k).length ? list(k).map(r => rule(s,r)) : html`<li class="soft">Nothing here.</li>`}</ul></section>`)}</div>
    ${list("unknown").length > 0 && html`<ul>${list("unknown").map(r => rule(s,r))}</ul>`}
    ${unsure && !dry.some(r => !r.sentence && !r.afterYes) && html`<p>${after()}</p>`}
    ${dry.length > 0 && dryRuns(s,dry)}</section>`;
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

function position(rule) {
  return html`${rule?.sentence || rule?.outcome || "AMC could not read this rule."}${rule?.aDay != null && html` · ${rule.aDay} a day`}`;
}

const choices = new Map([["","Keep the house rule"],["ASK_FIRST","Asks first"],["NEVER","Never"]]);

function edit(s) {
  const own = s.own;
  if (!own || own.agentId !== s.id || !own.kinds?.length) return "";
  return html`<details id="own" ${globalThis.location?.hash === "#own" && html`open`}><summary>Rules for this agent</summary><p>${own.sentence} ${own.savedBy}</p>
    ${own.kinds.map(k => html`<p>${action(k.actionClass)} · House · ${position(k.house)} · This agent · ${position(k.agent)}</p>`)}
    ${role(s,"OWNER") && s.kill?.active === false && s.freeze?.active === false ? html`<form data-act="reviewRules">
    ${own.kinds.map(({actionClass:k}) => html`<label for="kind-${k}">${action(k)}</label>
      <select id="kind-${k}" name="${k}">${[...choices]
        .map(([v,w]) => html`<option value="${v}" ${v === (own.actions?.[k] ?? "") && html`selected`}>${w}</option>`)}</select>
      ${k !== "READ_ONLY" && html`<label for="limit-${k}">Daily limit for ${action(k)}</label>
        <input id="limit-${k}" name="limit-${k}" type="number" min="1" value="${own.dailyLimits?.[k]}">`}`)}
      <label for="folder">Folder inside this workspace</label><input id="folder" name="folder" value="${own.folder}">
      ${submit("Review changes")}</form>` : html`<p>Only an owner can change these rules while work is open.</p>`}</details>`;
}

/** The list of the page "What an AI may do", in its words, as on the card of Enforce beside the chat. */
function listed({ may }) {
  const rows = (may?.facts ?? []).filter(({ label }) => /^(?:Without a question|Asks first|Not allowed|Off in )/.test(label));
  return rows.length > 0 && html`<section class="r-house"><h2>What it may do in this folder</h2>
    ${table(["What AMC does","Steps"],rows.map(({ label,value }) => [label,value]))}</section>`;
}

export function view(s) {
  return tab(s,title,a => {
    if (a.watched) return html`<h1>AMC only watches ${a.name}.</h1><p>AMC cannot stop this program.</p>
      ${role(s,"OWNER","OPERATOR") && btn("Build a new agent", { to:"./a4?new=1", go:true })}`;
    const pending = a.project && s.gates?.gates?.some(g => g.status === "PENDING");
    const offerSwitch = !pending && !a.stopped && canSwitch(s);
    const rows = Array.isArray(s.rules?.outcomes) ? boardRows(s.rules) : [];
    const short = s.rules?.agentId === s.id && s.rules.policy === "signed" && openWork(s) && !a.stopped &&
      (a.registered || a.project) && inShort(rows);
    return html`<div class="r-lead"><header class="lede"><h1>${short && s.may?.says || short || version(s,a.project)}</h1>
      ${short && a.project && html`<p>${version(s,a.project)}</p>`}
      ${s.rulesError === "PLAN_UNCHECKED" ? noRules(s) : html`<p>What the agent may do here. Stops and limits can change the answer.</p>`}</header>
      ${pending ? btn("Read the request and decide", { to: planUrl(a.project), go:true }) :
        offerSwitch ? btn("Review working rules",{act:"previewWorking",go:true}) :
        s.may ? btn("Change what it may do", { to:"./ai-rules", go:true }) : btn("House rules", { to:"./house-rules", go:true })}</div>
      ${(pending || offerSwitch || s.may) && html`<a class="r-link" href="./house-rules">House rules</a>`}
      ${!a.registered && !a.project && html`<p>AMC could not confirm this agent. These results alone do not show it exists.</p>`}
      ${listed(s)}
      <details id="kinds"><summary>Kinds of actions in the house rules</summary>${board(s,a,rows)}</details>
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
  const [controls,may] = await Promise.all([get("/api/v1/policy/controls").catch(() => null),
    a.watched ? null : get("/api/v1/surfaces/enforce?agentId=" + enc(s.id)).then(answer => answer.card,() => null)]);
  const patch = { controls,may };
  if (a.project) {
    Object.assign(patch, await read("gates",s));
    if (a.live) patch.releases = await get(projectPath(a.project) + "/releases").catch(() => null);
  }
  if (s.rules?.agentRules && !a.watched) patch.own = await get(ownPath + "?agentId=" + enc(s.id)).catch(() => null);
  update(api,patch);
}

const working = "/api/v1/policy/working-rules";
const canSwitch = s => !s.me?.isAdmin && s.me?.userId !== "bootstrap-admin" && !s.offline &&
  s.rules?.agentId === s.id && s.rules.canSwitchOn === true &&
  openWork(s) && !s.writing && role(s,"OWNER");
const changed = "It changed while you were reading. Open it again.";

async function previewWorking(_,__,api) {
  if (!canSwitch(api.state) || !await stillHere(api)) return;
  try {
    const preview = await send(api,working,{set:"working"});
    if (!api.me || !canSwitch(api.state)) return;
    if (preview.signed !== false || preview.set !== "working" || !/^[a-f0-9]{64}$/.test(preview.digest) ||
        !Array.isArray(preview.words) || !preview.words.length || !preview.words.every(w => typeof w === "string" && w.trim())) throw new Error();
    api.set({workingDigest:preview.digest});
    api.ask("Change the rules for the whole workspace?", "These rules affect every agent. Read each change before signing.",
      html`<div class="r-reasons">${preview.words.map(w => html`<p>${w}</p>`)}</div>
        ${btn("Sign and switch on",{act:"switchWorking"})}${btn("Cancel",{act:"amc-shut"})}`);
  } catch(e) { api.draw({message:problem(e)}); }
}

async function switchWorking(_,__,api) {
  const approve = api.state.workingDigest;
  if (!approve || !canSwitch(api.state)) return;
  api.set({workingDigest:null});
  api.shut();
  if (!await stillHere(api) || !canSwitch(api.state)) return;
  try {
    const signed = await send(api,working,{set:"working",approve});
    if (signed.signed !== true || signed.set !== "working" || signed.digest !== approve || !signed.eventId) throw new Error();
    location.reload();
  } catch(e) {
    api.draw({rules:null,message:e.code === "RULES_CHANGED" ? changed : problem(e)});
    if (api.me) api.draw(await read("rules",api.state));
  }
}

export const acts = {
  previewWorking, switchWorking,
  why(value,_,api) { api.draw({explained:api.state.explained === value ? null : value}); },
  reviewRules(_,form,api) {
    const s = api.state, own = s.own, data = new FormData(form);
    if (!role(s,"OWNER") || !own || own.agentId !== s.id || s.kill?.active !== false || s.freeze?.active !== false) return;
    const body = { agentId:s.id, actions:{}, dailyLimits:{}, folder:data.get("folder") || null, expected:own.digest };
    const words = own.kinds.map(({actionClass:k}) => {
      if (data.get(k)) body.actions[k] = data.get(k);
      if (data.get("limit-"+k)) body.dailyLimits[k] = Number(data.get("limit-"+k));
      return html`<p>${action(k)} · ${choices.get(body.actions[k] ?? "") ?? body.actions[k]} · ${body.dailyLimits[k] || "House limit"}</p>`;
    });
    api.set({ reviewed:body });
    api.ask("Save these rules for " + selected(s).name + "?", "This replaces the agent’s list. House rules still apply.",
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
    } catch(e) { api.draw({ message:e.code === "RULES_CHANGED" ? changed : problem(e) }); }
  }
};
