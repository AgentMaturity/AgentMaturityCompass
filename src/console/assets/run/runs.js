import { html, fill } from "../look/html.js";
import { btn, cmd, seg } from "../look/kit.js";
import { strengthName } from "../look/parts/strength.js";
import { table } from "../look/parts/table.js";
import { stamp, clock, planUrl } from "../home/facts.js";
import { read } from "../home/read.js";
import { tab, update } from "./agent.js";
import { dayOf, line } from "./day.js";
import { taskRows, active, after } from "./facts.js";
import { now, nowActs, readNow, watchNow } from "./now.js";
import { stillHere } from "../self/reads.js";
import { enc, get, role, send, problem } from "./common.js";

export const title = "What it did";
const sessions = "/api/v1/evidence/sessions";
const query = s => "?agentId=" + enc(s.id);
const timed = n => Number.isFinite(n) ? clock(n) : "Time unknown";
const stampOf = row => html`<time>${stamp(row.at)}</time>`;
const filters = [["all","All"],["failed","Failed"],["stopped","Stopped"]];
const indexOf = (rows, i) => Math.max(0,Math.min(rows.length-1, i || 0));
const events = { "turn/start":"Started a turn", "turn/end":"Ended a turn", "session/open":"Opened the chat",
  "tool/call":"Asked to use a tool", "tool/result":"Tool result", "approval/request":"Asked for a yes",
  "approval/answer":"Answer to a request", "request/header":"Question", "request/response":"Answer",
  "turn/seal":"Sealed the record", "session/close":"Closed the chat", "request/failure":"No answer" };

export function steps(s) {
  if (s.actions) return s.actions.map(a => {
    const elapsed = Number.isFinite(a.answeredAt) && Number.isFinite(a.askedAt) ? a.answeredAt - a.askedAt : -1;
    return { at:a.at, name:a.tool, words:[a.simulated ? "Only simulated" : a.outcome, a.approvedBy,
      elapsed >= 0 && `Waited ${Math.round(elapsed/1000)} seconds`].filter(Boolean).join(" · ") };
  });
  return (s.timeline?.events ?? []).map(e => ({ at:e.ts, name:events[e.type] || e.type, words:e.eventHash, ask:e.type === "approval/request" }));
}

function paper(rows,i) {
  const a = rows[i];
  return html`<p class="r-time num">${timed(a.at)}<small>Step ${i+1} of ${rows.length}</small></p>
    <div><h2>${a.name}</h2><p class="soft small">${a.words}</p></div>`;
}
function strip(s) {
  const rows = steps(s);
  if (!rows.length) return html`<p>No steps to show.</p>`;
  const i = indexOf(rows,s.slot);
  return html`<section class="pane r-run" data-lamp="1"><p class="soft r-hint">Move along the bars to read each step.</p>
    <div class="r-bars" style="--n:${rows.length}">${rows.map(r => html`<i class="${r.ask && "r-ask"}"></i>`)}
    <input id="walk" name="step" aria-label="Step in this run" type="range" min="1" max="${rows.length}" value="${i+1}"
      aria-valuetext="Step ${i+1} of ${rows.length} · ${rows[i].name}" class="r-walk"></div>
    <div class="r-ends"><span>${timed(rows[0].at)}</span><span>${timed(rows.at(-1).at)}</span></div></section>
    <div class="card r-act"><div class="r-actin" aria-live="polite">${paper(rows,i)}</div><div class="r-step">
    ${btn("One step back",{act:"step",val:-1})}${btn("Next step",{act:"step",val:1})}</div></div>
    <section class="pro">${table(["Step","Time","What","Record"], rows.map((r,j) => [j+1,stampOf(r),r.name,r.words]))}</section>`;
}

function story(s) {
  const poll = s.poll, t = poll?.task;
  if (s.unavailable) return html`<p>AMC could not read this run. Look again.</p>`;
  if (s.actions) return strip(s);
  if (!t) return "";
  return html`<section><h2>${t.trial ? "Test run · Made-up data" : "Your chat"}</h2>
    <p>${stamp(t.createdAt)} to ${stamp(t.updatedAt)} · ${t.state} · ${t.provider === "stub" ? "Made-up data. No AI ran." : t.model || t.provider}</p>
    ${["starting","running"].includes(t.state) && Number.isInteger(t.revision) &&
      role(s,"OWNER","OPERATOR","APPROVER","VIEWER","AUDITOR") && btn("Stop this run",{act:"cancelTask",val:t.taskId})}
    ${t.trial ? html`<p>The AI gets the words of the job. This test uses no tools.</p>` : strip(s)}
    ${(poll.truncated || s.timeline?.truncated) && html`<p>Only the latest steps are shown.</p>`}
    ${!t.trial && !active(t) && !s.timeline && html`<p>AMC could not read the times.</p>`}
    ${poll.events?.map(e => html`<article class="card"><h3>${({user:"Question",assistant:"Answer",tool:"Tool call","tool-update":"Tool result"})[e.kind] || "Plan"}</h3>
      <p class="r-text">${e.text}</p><p>${e.status}</p></article>`)}
    <p>AMC recorded this. A record alone cannot say whether an answer was right.</p>
    ${t.trial && btn("See the checks",{to:"./tune?agent="+enc(s.id)})}</section>`;
}

function history(s) {
  const list = s.sessions?.sessions;
  if (!list) return html`<p>${s.failedCheck ? "AMC lists nothing here, because its records did not pass their check." :
    "AMC could not list the recorded sessions."}</p>`;
  const rows = list.filter(r => !r.unreadable && r.agentId === s.id);
  return html`<div>
    ${rows.some(r => !r.sealed) && html`<p>An open session has not been closed and sealed yet. It may be working or idle.</p>`}
    ${rows.length !== list.length && html`<p>Some records could not be read. They are left out.</p>`}
    ${list.length === 0 && html`<p>No sessions recorded yet.</p>`}
    <div class="r-list glass">${rows.map(r => btn(`${stamp(r.startedAt)} · ${r.sealed ? "Sealed" : "Open"} · ${r.sessionId}`,
      { act:"session",val:r.sessionId }))}</div>
    ${s.sessions.nextCursor != null && btn("Older sessions",{act:"older"})}</div>`;
}

function pro(s,a) {
  const id = enc(s.id), rates = s.rates;
  const records = s.records?.records?.filter(r => r.agentId === s.id && r.activity);
  return html`<section class="pro"><h2>Recorded work</h2>
    ${a.watched && html`
        ${s.health?.map(h => html`<p>${h.provider} · ${Number.isFinite(h.when) ? "Last verified record " + stamp(h.when) :
          "AMC could not confirm the latest record."} ${Number.isFinite(h.until) && "Watch ends " + stamp(h.until)}</p>`)}
    `}
    ${rates && html`<p>${rates.toolOutcomes?.total} tool results over 24 hours · ${rates.toolOutcomes?.failed} failed ·
      ${rates.toolOutcomes?.outcomeUnknown} unknown. ${rates.truncated && "Only part of the day was counted."}</p>`}
    ${records?.length > 0 && table(["Time","What","Who","Fingerprint"],records
      .map(r => [stampOf(r),html`<a href="./evidence?record=${enc(r.id)}">${r.sentence || r.type}</a>`,
        r.who || strengthName(r.strength),r.fingerprint]))}
    ${s.records?.nextCursor && html`<p>More records are available in Evidence.</p>`}
    <div class="actions">${btn("Runs from the terminal",{to:"./runtime?agent="+id})}
    ${role(s,"OWNER","AUDITOR","OPERATOR") && btn("Plan a rewind",{to:"./rewind?agent="+id})}
    ${btn("Watch a new version",{to:"./monitoring?agent="+id})}
    ${role(s,"OWNER") && html`<a href="../trace-investigation?agent=${id}">Investigate project traces</a>`}</div>
    ${cmd("amc sessions list --agent " + id,"List runs")}
    ${cmd("amc session show <id> --spine","Read a run step by step")}</section>`;
}

function firstAction(s,a) {
  if (a.watched) return btn("How to start watching",{to:"./connect?what=agent",go:true});
  if (!role(s,"OWNER","OPERATOR") || a.stopped || s.kill?.active !== false || s.freeze?.active !== false) return "";
  return btn("Give it a job",{to:a.project && !a.live && !a.here ? planUrl(a.project) : "./chat?agent=" + enc(s.id) + "&chat=new&folder=1",go:true});
}

function runList(s,tasks) {
  const available = s.sessions?.sessions?.length;
  if (!tasks.length && s.tasks && (available === 0 || s.sessions === undefined)) return "";
  const source = s.source || (!tasks.length && s.sessions !== undefined ? "recorded" : "mine");
  const mine = source === "mine";
  const shown = tasks.filter(t => !s.only || s.only === "all" || t[s.only]);
  return html`<section class="r-house"><div class="title-row"><h2>Runs</h2>
    ${seg("source",source,[["mine","Your runs"],["recorded","Recorded sessions"]],"Which records")}</div>
    ${!s.tasks && html`<p>AMC could not read your runs.</p>`}
    ${mine && s.sessions === null && html`<p>AMC could not list the recorded sessions.</p>`}
    ${mine && s.tasks && html`${tasks.length > 0 && seg("filter",s.only || "all",filters,"Which runs")}
      ${shown.length ? html`<div class="r-list glass">${shown.map(t =>
        btn(html`<span${!t.trial && t.title && html` data-named`}>${t.label}</span> · ${stamp(t.createdAt)} · ${t.state === "running" ? "Working" : t.state}`,
          { act:"run",val:t.taskId,cls:"r-pick" }))}</div>` : html`<p>No matching runs yet.</p>`}`}
    ${!mine && (s.sessions === undefined ? html`<p>Reading the records…</p>` : history(s))}
  </section>`;
}

export function view(s) {
  return tab(s,title,a => {
    const tasks = taskRows(s);
    const day = s.day, empty = day?.complete && day.count === 0 && day.marks?.length === 0;
    const start = !tasks.length && s.tasks && s.sessions?.sessions?.length === 0 && day?.complete;
    const codex = a.watched && a.hooks.some(h => h.provider?.toLowerCase() === "codex");
    const first = empty && s.inventory?.lastSeenKnown && a.lastSeenTs === null;
    const next = (a.watched ? first : start) && firstAction(s,a);
    const c = s.counts;
    return html`<div class="r-lead"><header class="lede"><h1>${title}</h1>
      ${a.project && !a.live && html`<p>It is not live yet.</p>`}
      ${c && html`<p>${c.sessions} sessions · ${c.actions} actions · ${c.asked} requests since the recorded launch.
        ${!c.complete && "Only part of the work was counted."}</p>`}</header>
      ${btn("Open Evidence",{to:"./evidence?agent="+enc(s.id),go:!next,quiet:!!next})}</div>
      ${now(s)}
      ${day !== undefined && line(day,a.watched,undefined,empty && html`<h2>${first && codex ? "Nothing recorded yet from Codex. Ask it something in its folder." : "Nothing recorded today"}</h2>${next}`)}
      ${start && !empty && !a.watched && html`<div class="r-note"><span>There are records for this day, but no runs to open.</span>${next}</div>`}
      ${a.watched && html`<p>${codex ? "AMC keeps the tool, time and fingerprint and sometimes the program and model, without your prompts or the rest of the command." :
        "AMC only watches this program and cannot tell whether it is running."}</p>
        ${btn("Write a report",{to:"./incident?agent="+enc(s.id)})}`}
      <div id="story">${story(s)}</div>
      ${runList(s,tasks)}
      ${s.waiting?.items?.filter(q => q.agentId === s.id && q.kind === "call").map(q =>
        html`<p><a href="./approvals?agent=${enc(s.id)}&amp;approval=${enc(q.id)}">${q.toolName || "Request"}</a> · ${after(s.answer?.id === q.id ? s.answer : q)}
          ${btn("Check this request",{act:"checkRequest",val:q.id,quiet:true})}</p>`)}
      ${pro(s,a)}`;
  });
}

async function loadSessions(s, cursor) {
  const url = sessions + query(s) + "&limit=20" + (cursor == null ? "" : "&cursor=" + enc(cursor));
  try {
    const page = await get(url);
    const before = cursor == null ? [] : s.sessions.sessions;
    const seen = new Set(before.map(r => r.sessionId));
    return { sessions: { ...page, sessions:[...before,...page.sessions.filter(r => !seen.has(r.sessionId))] } };
  } catch(e) { return { sessions:null, failedCheck:e.status === 409 }; }
}
async function health(api,providers) {
  if (api.state.checking || document.hidden) return;
  api.set({checking:true});
  const health = [];
  for (const provider of providers) {
    if (!api.me) return;
    const h = await get("/api/v1/watch/hooks/" + enc(provider) + "/health").catch(() => null);
    const match = h?.agentId === api.state.id && h.provider === provider;
    const event = match && h.evidence?.state === "verified" && h.evidence.lastEvent;
    health.push({provider, when:Date.parse(event?.observedAt), until:Date.parse(match && h.installation?.expiresAt)});
  }
  api.set({checking:false});
  update(api,{health});
}
export async function more(api,a) {
  const s = api.state;
  update(api,await readNow());
  if (a.watched) {
    const providers = [...new Set(a.hooks.map(h => h.provider))];
    api.set({providers});
    await health(api,providers);
  }
  update(api,{ day:await dayOf(s.id,s.now).catch(() => null) });
  if (a.live) update(api,await read("counts",s));
  update(api,await loadSessions(s));
  update(api,await read("waiting",s));
  const rates = await get("/api/v1/runtime/tool-rates" + query(s) + "&window=24h").catch(() => null);
  const records = await get("/api/v1/evidence/records" + query(s)).catch(() => null);
  update(api,{ rates, records });
}

async function openRun(api,id,session = false, polling = false) {
  const s = api.state, request = {};
  api.set({ request });
  const path = "/api/v1/native-tasks/" + enc(id);
  let patch;
  try {
    if (session) patch = { actions:(await get(sessions + "/" + enc(id) + "/actions" + query(s))).actions };
    else {
      const poll = await get(path + query(s) + "&cursor=0");
      if (poll.task?.taskId !== id || poll.task.agentId !== s.id) throw new Error();
      const timeline = !poll.task.trial && !active(poll.task) && await get(path + "/timeline" + query(s)).catch(() => null);
      patch = { poll, timeline, tasks:{ tasks:s.tasks.tasks.map(t => t.taskId === id ? poll.task : t) } };
    }
  } catch { patch = { unavailable:true }; }
  if (api.state.request !== request) return;
  update(api,{ actions:null, poll:null, timeline:null, slot:0, unavailable:false, ...patch });
  if (!polling) document.querySelector("#story")?.scrollIntoView({block:"center"});
}
function walk(api,value) {
  const rows = steps(api.state), slot = indexOf(rows,value);
  const range = document.getElementById("walk");
  if (!range || !rows.length) return;
  if (value < 0 || value >= rows.length) {
    api.say(value < 0 ? "This is the first step." : "This is the last step.");
    return;
  }
  api.set({slot});
  range.value = slot+1;
  range.setAttribute("aria-valuetext", `Step ${slot+1} of ${rows.length} · ${rows[slot].name}`);
  fill(document.querySelector(".r-actin"),paper(rows,slot));
}
export function mount(root,api) {
  const range = root.querySelector("#walk");
  if (range) {
    range.value = range.defaultValue;
    api.set({slot: Number(range.value)-1});
    range.oninput = () => walk(api,Number(range.value)-1);
  }
  const t = api.state.poll?.task;
  const providers = api.state.providers, look = watchNow(api);
  const watch = providers?.length && setInterval(() => void health(api,providers),60000);
  if (!active(t)) return () => { clearInterval(watch); look(); };
  const timer = setInterval(() => {
    if (document.hidden) return;
    clearInterval(timer);
    void openRun(api,t.taskId,false,true);
  },2000);
  return () => { clearInterval(timer); clearInterval(watch); look(); };
}
export const acts = { ...nowActs,
  async cancelTask(id,_,api) {
    const task = api.state.poll?.task;
    if (task?.taskId !== id || task.agentId !== api.state.id || !["starting","running"].includes(task.state) ||
        !Number.isInteger(task.revision) || !await stillHere(api)) return;
    let message = "Asked to stop this run. Check its state below.";
    try { await send(api,"/api/v1/native-tasks/"+enc(id)+"/cancel"+query(api.state),{expectedRevision:task.revision}); }
    catch(e) { message = problem(e); }
    if (!api.me || api.state.poll?.task?.taskId !== id) return;
    api.set({message});
    await openRun(api,id);
  },
  async checkRequest(id,_,api) {
    const s = api.state;
    if (!s.waiting?.items?.some(q => q.agentId === s.id && q.kind === "call" && q.id === id)) return;
    const row = await get("/approvals/requests/" + enc(id)).catch(() => null);
    if (row?.request?.agentId !== s.id || row.request.approvalRequestId !== id)
      return update(api,{answer:null,message:"AMC could not check this request."});
    update(api,{answer:{id,happened:row.happened,sentence:row.sentence},message:after(row)});
  },
  step(v,_,api) { walk(api,(api.state.slot || 0)+Number(v)); },
  source(v,_,api) { api.draw({source:v,poll:null,actions:null,request:null,unavailable:false}); },
  filter(v,_,api) { api.draw({ only:v, poll:null, actions:null, request:null }); },
  session(v,_,api) { return openRun(api,v,true); },
  run(v,_,api) { return openRun(api,v); },
  async older(_,__,api) { update(api,await loadSessions(api.state,api.state.sessions.nextCursor)); }
};
