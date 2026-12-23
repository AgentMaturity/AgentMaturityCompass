import { apiPatch } from "../api.js";
import { html } from "../look/html.js";
import { btn, cmd, seg } from "../look/kit.js";
import { agents } from "../agents/facts.js";
import { agentUrl, stamp } from "../home/facts.js";
import { read } from "../home/read.js";
import { stillHere } from "../self/reads.js";
import { dayOf, line } from "./day.js";
import { enc, get, post, reports, recordPath, reportLink, role, field, submit,
  requireWords, problem, again, note, result, entry } from "./common.js";

export const title = "Something went wrong";
const stations = ["health","education","environment","mobility","governance","technology","wealth"];
const canWrite = s => !s.writing && !s.uncertain && role(s,"OPERATOR","OWNER");
const canReview = s => !s.writing && !s.uncertain && role(s,"AUDITOR","OWNER") && s.me.userId !== "bootstrap-admin";
const levels = [["LOW","A little"],["MEDIUM","Medium"],["HIGH","Very"]];
const agentName = id => id === "workspace" ? "All of AMC" : id;
const listing = () => get(reports + "?agent=*&limit=200");
const status = item => ({OPEN:"Open",RESOLVED:"Closed",INVESTIGATING:"Being checked",MITIGATED:"Action taken",POSTMORTEM:"Under review"})[item.state] || "State unknown";

function group(rows) {
  const map = new Map();
  for (const row of rows) {
    const key = JSON.stringify([row.title,row.agentId,row.state]);
    if (!map.has(key)) map.set(key,[]);
    map.get(key).push(row);
  }
  return [...map.values()];
}
function list(s) {
  const data = s.list, rows = data?.incidents;
  if (!Array.isArray(rows)) return html`<p>AMC could not read the reports. Look again.</p>`;
  const partial = data.warnings?.length || data.unsigned?.rejected || data.unsigned?.unreadable;
  return html`<section><h2>Recent reports</h2>
    ${partial ? html`<p>AMC could not check every report.</p>` : !rows.length && !data.unsigned?.count && html`<p>No report is open.</p>`}
    ${rows.length >= 200 && html`<p>Older reports may be missing.</p>`}
    ${group(rows).map(items => html`<details id="group-${enc(items[0].incidentId)}" ${items.length === 1 && html`open`}>
      <summary>${items[0].title} · ${status(items[0])} · ${agentName(items[0].agentId)} ${items.length > 1 && "× " + items.length}</summary>
      ${items.map(r => btn(stamp(r.createdTs)+" · "+r.severity,{to:reportLink(r.incidentId)}))}</details>`)}
    ${data.unsigned?.incidents?.map(r => html`<p>Unsigned report · ${r.title} · ${agentName(r.agentId)} · ${stamp(r.createdTs)}</p>`)}</section>`;
}

function create(s) {
  const ids = [...new Set(["workspace",...agents(s).map(a => a.agentId),...(s.agent ? [s.agent] : [])])];
  return html`<h1>Something went wrong</h1><p>AMC does not open a report by itself when an agent falls silent.</p>
    ${result(s)}
    ${canWrite(s) ? html`<div class="r-tune">
      <form class="card" data-lamp="1" data-act="create"><h2>What happened?</h2>
        <label for="forAgent">Which agent?</label><select id="forAgent" name="agentId">
        ${ids.map(id => html`<option value="${id}" ${s.agent === id && html`selected`}>${agentName(id)}</option>`)}</select>
        <div class="title-row"><span>How serious?</span>${seg("severity",s.severity || "MEDIUM",levels,"How serious?")}</div>
        <input type="hidden" id="severity" name="severity" value="${s.severity || "MEDIUM"}">
        <label for="headline">Title</label><input id="headline" name="title" maxlength="500" required>
        ${field("description","What did you see?",20000)}${submit("Write a report",true)}</form>
      <aside class="r-tell">
        <section class="card"><h2>Who must know?</h2><p>Tell the people who need to act. After you open the report, an owner or auditor can record whether an outside notice is needed.</p></section>
        <section class="card"><h2>By when?</h2><p>Open the report and choose your field of work to check possible dates. AMC does not send a notice.</p></section>
      </aside></div>` : !s.writing && !s.uncertain && html`<p>Only an operator or owner can write a report.</p>`}
    ${list(s)}`;
}
function notice(s) {
  const c = s.clocks, rows = c?.clocks;
  return html`<aside class="r-tell"><section class="card"><h2>Who must know?</h2>
    <p>Does someone outside have to know?</p>
    ${canReview(s) && !rows && html`<p>Check possible dates first, then record your decision.</p>`}
    ${canReview(s) && rows && seg("outside",s.choice,[["yes","Yes"],["no","No"],["unknown","I do not know"]],"Outside notice")}
    ${s.choice === "unknown" && html`<p>AMC does not write this down.</p>`}
    </section><section class="card"><h2>By when?</h2>
    <p>No lawyer has checked these times. AMC does not send a notice. If you knew earlier, a date here may be too late.</p>
    <form data-act="dates"><label for="station">Field of work</label><select id="station" name="station">
      ${stations.map(v => html`<option value="${v}" ${v === c?.station && html`selected`}>${v}</option>`)}</select>
      ${submit("Check possible dates")}</form>
    ${c === null && html`<p>AMC could not check the dates.</p>`}
    ${rows && html`<p>These are possible duties. Check which ones apply.</p>
      ${rows.map(r => html`<details id="clock-${enc(r.clockId)}"><summary>${r.instrument} · ${r.article} ·
        ${r.dueTs ? stamp(r.dueTs) : "No date yet"}</summary>
        <p>${r.authority} · ${r.condition} · ${r.deadline?.amount} ${r.deadline?.unit} · ${r.status}</p>
        ${r.triggerTs && html`<p>Counted from ${stamp(r.triggerTs)}</p>`}
        ${canWrite(s) && r.trigger !== "CALENDAR_YEAR_END_AFTER_AWARENESS" && html`<form data-act="begin" data-val="${r.clockId}">
          <label for="at-${enc(r.clockId)}">When did this happen? ${r.trigger.replaceAll("_"," ").toLowerCase()}</label>
          <input type="datetime-local" name="at" id="at-${enc(r.clockId)}" required>
          <p>Use the time on this computer. AMC takes no time before the report was opened.</p>${submit("Record this time")}</form>`}</details>`)}
      ${canReview(s) && ["yes","no"].includes(s.choice) && html`<form data-act="decision">
        ${rows.map(r => html`<label for="law-${enc(r.clockId)}"><input type="checkbox" id="law-${enc(r.clockId)}" name="law" value="${r.clockId}">${r.instrument} · ${r.article}</label>`)}
        ${field("rationale","Why?")}${submit(s.choice === "yes" ? "Record that a notice is needed" : "Record that no notice is needed")}</form>`}`}</section></aside>`;
}

function detail(s) {
  const r = s.report;
  if (!r) return html`<h1>Something went wrong</h1><p>AMC could not read this report.</p>${result(s)}`;
  const a = agents(s).find(a => a.agentId === r.agentId);
  const closed = r.state === "RESOLVED", end = r.transitions?.findLast(t => t.toState === "RESOLVED");
  return html`${a && btn(a.name,{to:agentUrl(a.agentId),quiet:true})}
    <header class="lede"><h1>${r.title || title}</h1><p>${status(r)} · ${r.severity} · ${agentName(r.agentId)}</p></header>
    ${result(s)}<h2>What happened?</h2><p class="r-text">${r.description}</p>
    <p>Opened ${stamp(r.createdTs)} ${r.openedBy && "by "+r.openedBy}</p>
    ${a?.watched && html`<p>Nobody knows yet whether it runs.</p>${s.day !== undefined && line(s.day,true,r.createdTs)}
      <div class="r-sheets"><section class="card"><h2>What AMC knows</h2><p>${a.last}. AMC only watches it in
      ${a.hooks.map(h => h.provider).join(", ")}.</p></section><section class="card"><h2>What AMC does not know</h2>
      <p>Whether it still runs, what it did since the last record or why the records ended.</p></section></div>`}
    <div class="r-tune">${closed ? html`<section class="card"><h2>What you found</h2><p>Closed ${stamp(end?.ts)} ${r.closedBy && "by "+r.closedBy}</p>
      <blockquote>“${end?.reason || "No words recorded."}”</blockquote></section>` :
      canWrite(s) ? html`<form class="card" data-act="close">${btn("Write down what you found",{act:"write",quiet:true})}
      ${field("finding","What did you find?",20000)}<p>Closing this report does not restart work.</p>
      ${submit("Close the report",true)}</form>` : !s.writing && !s.uncertain && html`<p>Only an owner or operator can close this report.</p>`}
    ${notice(s)}</div>
    ${r.reviews?.map(v => html`<p>Signed review · ${v.reviewerId} · ${stamp(v.reviewedTs)} · ${v.decision} · ${v.rationale}</p>`)}
    ${(r.reviewsUnreadable || r.rejectedReviews > 0) && html`<p>AMC could not check every review.</p>`}
    <div class="pro">${r.transitions?.map(t => html`<p>${stamp(t.ts)} · ${t.toState} · ${t.reason}</p>`)}
      ${cmd("amc evidence export --agent "+enc(r.agentId)+" --format csv --out records.csv","Export records")}</div>`;
}

export function view(s) {
  return entry(s,title) || html`<div class="r-inc">${note(s)}
    ${s.reportId ? html`${btn("All reports",{to:"./incident",quiet:true})}${detail(s)}` : create(s)}
    <div class="r-note">${!s.reportId && btn("Other problems",{to:"./operator-inbox"})}
      ${again()}${btn("Back to Home",{to:"./home",quiet:true})}</div></div>`;
}
async function current(id) {
  if (!id) return {list:await listing()};
  const r = await get(recordPath(id));
  if (r.incidentId !== id || !r.state) throw new Error();
  return { report:r };
}

export async function load({me}) {
  const q = new URLSearchParams(location.search), reportId = q.get("id");
  const s = { me,reportId,agent:q.get("agent"),now:Date.now() };
  try { return {...s,...await current(reportId)}; }
  catch(e) { return {...s,message:problem(e),offline:!e.status,signedOut:e.status === 401}; }
}

export function mount(root,api) {
  requireWords(root);
  if (api.state.started || api.state.signedOut) return;
  api.set({started:true});
  void (async () => {
    const patch = await read("inventory",api.state);
    if (api.state.signedOut || api.state.writing) return;
    const agent = root.querySelector("#forAgent")?.value;
    api.draw({...patch, agent:agent || api.state.agent});
    const r = api.state.report;
    if (r && agents(api.state).some(a => a.agentId === r.agentId && a.watched)) {
      const day = await dayOf(r.agentId,api.state.now).catch(() => null);
      if (!api.state.writing && !api.state.signedOut) api.draw({day});
    }
  })();
}
async function write(api,perform) {
  if (api.state.writing || api.state.uncertain) return;
  const id = api.state.reportId;
  api.set({writing:true});
  let message, success = false;
  try {
    if (!await stillHere(api)) return;
    message = await perform();
    success = true;
  } catch(e) { message = problem(e); }
  if (!api.me) return;
  const data = await current(id).catch(() => null);
  const clocks = api.state.clocks;
  const fresh = clocks && await get(recordPath(id)+"/clocks?station="+enc(clocks.station)).catch(() => null);
  if (success && !id) document.querySelector('[data-act="create"]')?.reset();
  api.draw({writing:false,uncertain:!data || !!(clocks && !fresh), ...data,clocks:fresh,choice:"",
    message:data ? message : "AMC could not check the result. Look again before trying again."});
}
export const acts = {
  again() { location.reload(); },
  severity(value,button,api) {
    if (!canWrite(api.state) || !levels.some(([v]) => v === value)) return;
    api.draw({agent:button.form.elements.agentId.value,severity:value});
  },
  write() { document.getElementById("finding")?.focus(); },
  create(_,form,api) {
    const data = Object.fromEntries(new FormData(form));
    if (!canWrite(api.state) || !data.title.trim() || !data.description.trim()) return;
    return write(api,async () => {
      const r = await post(reports,data);
      if (!r.ok || !r.data?.incidentId) throw new Error();
      location.assign(reportLink(r.data.incidentId));
      return "AMC opened the report.";
    });
  },
  close(_,form,api) {
    const r = api.state.report, resolution = form.elements.finding.value.trim();
    if (!resolution || !canWrite(api.state) || !r || r.state === "RESOLVED") return;
    return write(api,async () => {
      const latest = await current(r.incidentId);
      if (latest.report.state !== r.state) return "It changed while you were reading. Open it again.";
      const patch = await apiPatch(recordPath(r.incidentId),{resolution});
      if (patch?.data?.state !== "RESOLVED") throw new Error();
      return "AMC closed the report.";
    });
  },
  async dates(_,form,api) {
    const url = recordPath(api.state.reportId)+"/clocks?station="+enc(form.elements.station.value);
    api.draw({clocks:await get(url).catch(() => null),choice:""});
  },
  outside(v,_,api) { api.draw({choice:v}); },
  begin(id,form,api) {
    const s = api.state, row = s.clocks.clocks.find(r => r.clockId === id);
    const at = new Date(form.elements.at.value);
    if (!row || !canWrite(s)) return;
    if (at.getTime() < s.report.createdTs || at.getTime() > Date.now()) return api.toast("Choose a time between opening this report and now.");
    return write(api,async () => {
      const saved = await post(recordPath(s.reportId)+"/clock-events",{station:s.clocks.station,trigger:row.trigger,at:at.toISOString()});
      if (!saved?.ok || !saved.data) throw new Error();
      return "AMC recorded the time.";
    });
  },
  decision(_,form,api) {
    const s = api.state, rationale = form.elements.rationale.value.trim(), clockIds = new FormData(form).getAll("law");
    if (!canReview(s) || !rationale || !["yes","no"].includes(s.choice)) return;
    if (!clockIds.length) return api.toast("Choose which dates this decision covers.");
    return write(api,async () => {
      const decision = s.choice === "yes" ? "REPORT_REQUIRED" : "NO_REPORT_REQUIRED";
      const saved = await post(recordPath(s.reportId)+"/oversight",{decision,rationale,clockIds});
      if (!saved?.ok || !saved.data) throw new Error();
      return "AMC recorded your review. No notice was sent.";
    });
  }
};
