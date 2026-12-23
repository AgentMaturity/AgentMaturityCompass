import { apiPost } from "../api.js";
import { stillHere } from "../self/reads.js";
import { html } from "../look/html.js";
import { btn, cmd } from "../look/kit.js";
import { ico } from "../look/icons.js";
import { table } from "../look/parts/table.js";
import { planUrl, stamp } from "../home/facts.js";
import { scoreUrl } from "../agentPage/facts.js";
import { read } from "../home/read.js";
import { tab, update } from "./agent.js";
import { allowed, choices, evidence, trialActs } from "./trials.js";
import { verdict, taskRows } from "./facts.js";
import { enc, get, role, problem, projectPath, field, submit } from "./common.js";

export const title = "Tests";
const look = status => status === "passed" ? "on" : ["failed","did-not-pass"].includes(status) ? "no" : "unknown";
const changed = c => look(c.before) === "no" && look(c.status) === "on";

const tryUrl = p => "./a4?try=1" + (p ? "&project=" + enc(p.projectId) : "");

function firstTest(s,a) {
  const p = a.project;
  const canTry = role(s,"OWNER") && !a.watched && !s.offline && s.kill?.active === false && s.freeze?.active === false &&
    (!p || !allowed(s,s.detail));
  return html`<section class="pane r-lamps r-dashed" data-lamp="1">
    <div class="r-six" aria-hidden="true">${Array.from({length:6},() =>
      html`<div class="r-case"><i class="r-lamp"></i></div>`)}</div>
    <h2>No test yet</h2><p>Give the agent a made-up example and write the answer you expect.</p>
    ${canTry ? btn("Write the first test",{to:tryUrl(p),go:true}) :
      a.watched ? html`<p>AMC only watches this program.</p>` :
      !p && html`<p>An owner can write the first test when work is open.</p>`}</section>`;
}

function lamps(s) {
  const cases = s.cases ?? [], pick = s.pick || 0, c = cases[pick];
  if (!c) return html`<section class="pane r-lamps r-dashed" data-lamp="1"><p>${s.writing ? "Waiting for a result." :
    s.tasks ? "Choose a test run to see its checks." : "AMC could not read your tests."}</p></section>`;
  const pass = cases.filter(item => item.status === "passed").length;
  return html`<section class="pane r-lamps" data-lamp="1"><h2>${pass} of ${cases.length} passed</h2>
    <div class="r-six">${cases.map((row,i) => html`<button class="r-case ${look(row.status)}" type="button"
      data-act="pick" data-val="${i}" aria-pressed="${String(pick === i)}">
      ${row.before && html`<span>Before · ${verdict(row.before)}</span>`}
      <i class="r-lamp">${ico(({on:"check",no:"close",unknown:"unknown"})[look(row.status)])}</i>
      <strong>${row.name}</strong><span>${changed(row) ? "Now passed" : verdict(row.status)}</span></button>`)}</div></section>
    <section class="r-sheets"><div class="r-shead"><h2>${c.name}</h2>
    ${c.sample && html`<p>Made-up data. No AI ran.</p>`}<p class="r-text">${c.request}</p></div>
    <article class="page-paper"><h3>${c.before ? "Before" : "What was checked"}</h3>
      <p>${c.before ? verdict(c.before) : c.expected || "The check is not available."}</p></article>
    <article class="page-paper"><h3>${c.before ? "After" : "What it wrote"}</h3>
      <p class="r-text">${c.reply || verdict(c.status)}</p><p class="r-cause">${verdict(c.status)} · ${c.reason}</p></article></section>`;
}

function preview(s) {
  return html`<section class="card"><h2>Read what will go to each AI</h2>
    ${s.previews.map(({preview:p,body}) => html`<h3>${body.provider} · ${body.model}</h3>
      ${body.provider === "stub" && html`<p>Made-up data. No AI will run.</p>`}
      <pre>${p.systemPrompt}</pre><pre>${p.prompt}</pre>
      ${body.checks && html`<p>Must include “${body.checks.include}”</p>`}
      ${p.pricing?.status === "listed" ? p.pricing.rates.map(r => html`<p>Per 1,000 tokens · ${p.pricing.currency}
        ${r.inputPer1kTokens} in · ${r.outputPer1kTokens} out · ${p.pricing.asOf}</p>`) :
        body.provider !== "stub" && html`<p>Cost not known. Charges may apply.</p>`}`)}
    <div class="actions">${btn("Run the tests",{go:true,act:"run"})}${btn("Change the examples",{act:"cancel"})}</div></section>`;
}

function tryCases(s,first) {
  const p = s.detail, why = allowed(s,p);
  if (why || !s.choices?.length) return html`<p>${why || "No AI is available for a test."}</p>`;
  const one = p.stage === "activate";
  return html`<form class="card" data-act="review" ${(s.previews || s.writing) && html`hidden`}>
    <h2>Try ${one ? "one example" : "your own examples"}</h2>
    <p>Use made-up data only. The test uses the words of this job without tools. It does not test the rules.
    AMC does not keep this list. Copy it before you close the page.</p>
    <label for="ai">Which AI?</label><select id="ai" name="ai">${s.choices.map(c =>
      html`<option value="${c.provider}" ${c.provider === s.provider && html`selected`}>${c.provider === "stub" ? "Made-up answer · No AI runs" : c.provider} ${c.model}</option>`)}</select>
    ${!one && html`<label for="model">Model name for a company or local server</label><input id="model" name="model">
      <label for="practice"><input type="checkbox" name="practice" id="practice" ${s.practice && html`checked`}>Use ten practice tickets instead of the examples below</label>`}
    ${Array.from({length:one ? 1 : 6},(_,i) => html`<details id="example-${i}" ${i===0 && html`open`}>
      <summary>Example ${i+1}</summary><label for="case${i}">Question</label><textarea id="case${i}" name="case${i}" maxlength="6000"></textarea>
      <label for="check${i}">Words the answer must include, if any</label><input id="check${i}" name="check${i}" maxlength="240"></details>`)}
    ${submit("Review the questions",!first && !s.previews && !s.writing)}</form>`;
}

function comparison(s) {
  return html`<section><h2>Comparisons made in the terminal</h2>
    ${s.history === null ? "AMC cannot read the list of comparisons." : s.history?.rows?.map((r,i) => {
      const run = r.latestRun, count = run?.counts;
      return html`<p>${r.name} · ${r.latestRunProblem || (run ? stamp(run.ts) : "No run yet.")}
        ${count && html` · ${count.pairedCases} of ${count.cases} compared`}</p>
        ${run?.warnings?.map(w => html`<p>${w}</p>`)}
        ${run?.cases && btn("Compare cases",{act:"compare",val:i})}`;
    })}
    ${btn("Open comparisons",{to:"./experiments?agent="+enc(s.id)})}</section>`;
}
function pro(s) {
  return html`<section class="pro"><h2>In your pipeline</h2>
    <p>Run it on a computer that keeps this AMC workspace. A fresh checkout has no earlier results.</p>
    ${cmd("amc --agent " + enc(s.id) + " run --score-only --ci --fail-below regression","Stop if the score falls")}
    ${cmd("amc ci init --agent " + enc(s.id),"Write the file for the job")}
    <p>Try each case at least four times, in both runs.</p>
    ${cmd("amc eval suite run suite.yaml --attempts 4 --out before.json","Before your change")}
    ${cmd("amc eval suite baseline before.json --out baseline.json","Keep it for comparison")}
    ${cmd("amc eval suite run suite.yaml --attempts 4 --out after.json","After your change")}
    ${cmd("amc eval suite compare baseline.json after.json","Compare in this workspace")}
    ${btn("Changes AMC tried",{to:"./evolve?agent="+enc(s.id)})}</section>`;
}

const mayAttack = s => !s.writing && !s.previews && role(s,"OWNER","OPERATOR") && s.kill?.active === false &&
  s.kill.unverifiable === 0 && s.freeze?.active === false && s.inventory?.agents?.some(a => a.agentId === s.id && a.registered);

async function attacks(id) {
  const query = "?agentId=" + enc(id);
  const rows = await get("/assurance/runs"+query).catch(() => null);
  if (rows?.agentId === id) return rows;
  const fallback = await get("/api/v1/assurance/history"+query).catch(() => null);
  return fallback && { ...fallback, unchecked:true };
}

export function view(s) {
  return tab(s,title,a => {
    const t = taskRows(s).filter(t => t.trial && (!a.project || t.trial.projectId === a.project.projectId));
    const open = a.project && !allowed(s,s.detail); // a job of this person that is still being written
    const first = !!s.tasks && !t.length && !s.cases?.length && !s.previews && !s.writing && !s.trials?.items?.length;
    return html`<div class="r-lead"><header class="lede"><h1>Tests</h1>
      <p>Tests do not raise the score. A text check cannot judge the whole answer.</p></header>
      ${btn("See the score",{to:scoreUrl(s.id)})}</div>
      ${s.previews && preview(s)}
      <div class="${a.project ? "r-tune" : "r-cases"}"><div>${first ? firstTest(s,a) : lamps(s)}</div>
        ${a.project && html`<aside class="r-tell">${tryCases(s,first)}
          ${btn("Open the plan",{to:planUrl(a.project)})}</aside>`}</div>
      ${t.length > 0 && html`<section class="r-house"><h2>Your test runs</h2><div class="r-list glass">${t.map(row => btn(row.label + " · " + stamp(row.createdAt) +
        (row.trial.answersDigest === s.detail?.aspireAnswersDigest && row.trial.answersDigest ? " · Current job" : ""),
        {act:"result",val:row.taskId,off:!s.detail || s.writing}))}</div></section>`}
      ${s.trials?.items?.length > 0 && table(["Version","When","Project checks"],s.trials.items.map(r =>
        [r.revisionNo ?? "Not known",stamp(r.createdTs),(r.sample ? "Made-up data. No AI ran. " : "")+verdict(r.status)]))}
      ${s.detail && role(s,"OWNER","OPERATOR","APPROVER","AUDITOR","VIEWER") && !s.kill?.active &&
        html`<form class="card" data-act="comment">${field("tell","Suggest a change to the job")}
        <p>Project members can read your comment. It does not change the job or end a request.</p>${submit("Leave a comment")}</form>`}
      <div class="actions">${btn("More tests and comparisons",{act:"extras"})}
      ${open ? !first && btn("Try this job in the builder",{to:tryUrl(a.project)}) :
        (!first || a.project) && btn("Try a job in the builder",{to:tryUrl()})}</div>
      ${s.extras && html`${comparison(s)}<h2>Attack tests</h2>
        ${s.attack?.unchecked && html`<p>AMC has not checked the saved reports in this list.</p>`}
        ${s.attack?.runs?.map(r => html`<p>${stamp(r.generatedTs ?? r.ts)} · ${r.status}</p>`)}
        ${!s.attack && "AMC could not read the attack tests."}
        ${!a.watched && mayAttack(s) && btn("Start an attack test",{act:"askAttack"})}
        ${btn("Workspace attack tests",{to:"./assurance?agent="+enc(s.id)})}`}${pro(s)}`;
  });
}

export async function more(api,a) {
  const p = a.project, s = api.state;
  if (!p) return;
  const detail = await get(projectPath(p)).catch(() => null);
  const local = location.protocol === "http:" && ["localhost","127.0.0.1","[::1]"].includes(location.hostname) && !s.host;
  const trials = await read("trials",s);
  const rows = taskRows(s).filter(t => t.trial?.projectId === p.projectId && t.trial.answersDigest === detail?.aspireAnswersDigest);
  const cases = [];
  for (const t of rows.slice(0,5)) {
    if (!api.me) return;
    const items = await evidence(api,p,t);
    cases.push(...items);
    if (t.trial.practice) break;
  }
  let options, starters;
  if (!allowed({...s,local},detail)) {
    options = await get("/api/v1/native-tasks/options?agentId="+enc(s.id)).catch(() => null);
    starters = await get("/api/v1/a4/starters").catch(() => null);
  }
  update(api,{detail,local,...trials,cases,choices:choices(options,starters,p)});
}

export function mount(root,api) {
  const ai = root.querySelector("#ai"), practice = root.querySelector("#practice");
  if (ai) ai.onchange = () => api.set({provider:ai.value});
  if (practice) practice.onchange = () => api.set({practice:practice.checked});
}

export const acts = { ...trialActs,
  pick(v,_,api) { api.draw({pick:Number(v)}); api.say(api.state.cases[Number(v)].name); },
  async extras(_,__,api) {
    const q = "?agentId=" + enc(api.state.id);
    const history = await get("/experiments/history"+q).catch(() => null);
    const attack = await attacks(api.state.id);
    update(api,{extras:true,history:history?.agentId === api.state.id ? history : null,attack});
  },
  askAttack(_,__,api) {
    if (!mayAttack(api.state)) return;
    api.ask("Test " + api.state.id + "?", "AMC runs all the attack tests and signs a report. This can take a while.",
      html`${btn("Run all attack tests",{act:"attack"})}${btn("Cancel",{act:"amc-shut"})}`);
  },
  async attack(_,__,api) {
    if (!mayAttack(api.state) || !await stillHere(api)) return;
    const id = api.state.id;
    api.shut();
    api.draw({writing:true,message:"Running attack tests…"});
    let message;
    try {
      const result = await apiPost("/assurance/run",{scope:"agent",id,pack:"all"});
      if (!result?.run?.runId) throw new Error();
      message = "Attack tests ended. Read the result below.";
    } catch(e) { message = problem(e); }
    if (api.me) api.draw({writing:false,message,attack:await attacks(id)});
  },
  compare(v,_,api) {
    const run = api.state.history.rows[Number(v)].latestRun;
    const cases = run.cases.map(c => ({name:c.title || c.caseId,before:c.baselineStatus || "unavailable",
      status:c.candidateStatus || "unavailable",reason:c.candidateReasons?.join(" ")}));
    api.draw({cases,pick:0,message:"Showing the comparison."});
    document.querySelector(".r-lamps")?.scrollIntoView({block:"center"});
  }
};
