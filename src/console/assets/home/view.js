import { chatRole } from "../self/facts.js";
import { clinicOwner } from "../example/facts.js";
import { QUARTERS } from "../look/parts/dial.js";
import { companyLine } from "../look/parts/company.js";
import { emptyMonth } from "../look/parts/emptyMonth.js";
import { installed, stops } from "./routes.js";
import { ownYesQuestion } from "../aiRules/ownYes.js";
import { html } from "../look/html.js";
import { ico } from "../look/icons.js";
import { btn, cmd } from "../look/kit.js";
import { keepMyWork } from "../look/parts/account.js";
import { asksLine } from "../chat/handed.js";
import { agentUrl, builder, chatsHere, clock, cost, day, deadline, demo, greetingName, owner, planUrl, projects, records, stamp } from "./facts.js";
import { sinceCard } from "./since.js";
import { tip } from "./tips.js";
import { blocked, jobDoor, notices, stopWords, summary, update } from "./common.js";

const PARTS = ["aspire", "assemble", "adapt", "activate"];
const ask = (me, main, role = chatRole(me)) => role ? btn(role.label, { to: role.to, go: main, quiet: !main }) : html`<a class="pane h-ask" href="./chat">Ask any AI a question
  <span class="btn ${main ? "go" : "quiet"}">Open Chat ${ico("chat")}</span></a>`;
const build = () => html`<a class="btn" id="homeBuildTile" href="./a4?new=1">${ico("plus")}Give an agent a job</a>`;
const sample = s => clinicOwner(s.me) ? "./example" : `./chat?agent=${encodeURIComponent(s.id)}&sample=1`;

function first(s, title) {
  return html`<div class="w-top w-day"><h1 id="homeGreeting">${title}</h1>
    <p class="sub">${chatRole(s.me)?.text || "Ask a question, or see how AMC checks an agent’s work."}</p>
    <div class="w-bar" data-lamp="1.3">${ask(s.me, true)}${keepMyWork(s.me)}</div>
    <p class="sub"><a class="link" href="./settings#start">Set AMC up in four steps</a></p></div>
    ${shelf(s)}`;
}

function shelf(s) {
  const packs = demo(s.me);
  return html`<nav class="w-shelf" aria-label="Ways to start"><i class="w-ledge" aria-hidden="true"></i>
    <a class="w-stand" id="homeRunTile" href="${sample(s)}">
      <span class="w-name"><strong>See an agent at work</strong><small>Start with a sample task</small></span>
      <span class="w-art" aria-hidden="true"><span class="w-lt"><span class="paper"><span>Example</span>
        <b>Write a short note about the change in opening hours.</b></span><span class="pane">Save this note?</span></span></span></a>
    ${(builder(s) || s.me.thisComputer) && jobDoor()}
    <a class="w-stand" href="${packs ? "./industrypacks" : "./bring"}">
      <span class="w-name"><strong>${packs ? "Explore industry packs" : "Bring your things"}</strong>
        <small>${packs ? "Find examples for your work" : "From your other assistants"}</small></span>
      <span class="w-art" aria-hidden="true"><span class="w-bx"><i class="paper w-pg w-pa"></i><i class="paper w-pg w-pb"></i>
      <i class="paper w-pg w-pc"></i><i class="w-fa"><i class="paper"></i></i><i class="w-fb">${ico("folder", 74)}</i></span></span></a></nav>`;
}

function others(list, now) {
  return list.length > 0 && html`<ul class="h-then" aria-label="Also waiting">${list.map(q =>
    html`<li><a class="row" href="${q.to}">${ico(q.icon, 24)}<span class="row-main"><strong>${q.title}</strong>
    <span>${q.note || q.votes}</span></span><span class="tiny">${deadline(q.expiresTs, now)}</span></a></li>`)}</ul>`;
}

function scene(q, now) {
  return html`<div class="h-pic" data-lamp="1.15" aria-hidden="true"><div class="stack">
    <div class="paper"><strong>${q.projectName || q.agentName || q.name || q.agentId}</strong>
    <p>${q.summary || q.title || "The plan is ready."}</p>
    ${q.askedBy?.username && html`<p>Requested by ${q.askedBy.username}</p>`}
    ${q.expiresTs && html`<p>Ends ${stamp(q.expiresTs)}</p>`}</div>
    <div class="pane h-pane">${ico(q.icon || "file", 34)}<div><strong>${q.votes || "Open the plan"}</strong>
    <span>${q.id ? deadline(q.expiresTs, now) : "Check it before carrying it out."}</span></div></div></div></div>`;
}

/** The second day of a person without an account: the last chats stand where the welcome stood. */
const again = s => html`<div class="h-page"><div class="h-calm"><h1 id="homeGreeting"><span class="dim">${hello(s)}</span> Go on where you stopped.</h1>
  ${desk(s)}${keepMyWork(s.me)}</div>${shelf(s)}</div>`;

const aiOf = ({ provider, model }) => provider === "stub" ? "Made-up answers" : model || provider;
/** The desk: agents that wait for this person first, then the last chats. One place stays for a chat. */
function desk(s, steps = []) {
  const chats = chatsHere(s), asking = chats.filter(asksLine).length;
  const agents = steps.slice(0, chats.length ? 2 : 3).map(step => ({ to: step.to, title: step.name, line: step.text, small: QUARTERS[PARTS.indexOf(step.part)] }));
  const cards = chats.map(t => ({ to: `./chat?agent=${encodeURIComponent(s.id)}&chat=${encodeURIComponent(t.taskId)}`,
      named: Boolean(t.title), title: t.title || aiOf(t), line: asksLine(t) ? `It ${asksLine(t)}.` : t.title && aiOf(t),
      small: stamp(t.updatedAt), last: t.provider === "stub" && "No AI ran." }));
  const list = [...cards.slice(0, asking), ...agents, ...cards.slice(asking)].slice(0, 3);
  return html`<div class="h-desk" data-lamp="1.1">
    ${s.tasks === null && html`<p>AMC could not read your last chats.</p>`}
    <ul class="h-chats" aria-label="${steps.length ? "Where you left off" : "Your last chats"}">${list.map((card, i) =>
      html`<li style="--i:${i + (3 - list.length) / 2}"><a class="paper h-chat" href="${card.to}">
      <strong${card.named && html` data-named`}>${card.title}</strong>${card.line && html`<span>${card.line}</span>`}<small>${card.small}</small>${card.last && html`<span>${card.last}</span>`}</a></li>`)}</ul>${ask(s.me, true)}</div>`;
}

function stopTitle(s) {
  const stop = s.kill.kills?.find(k => k.scope.kind === "workspace");
  if (!stop?.signature || stop.signature === "unsigned" || s.kill.unverifiable) return "Check the stop order.";
  return stop.mode === "stop_new_effects" ? "Changes through AMC are stopped." : "Work through AMC is stopped.";
}

const hello = (s, hour = new Date(s.now).getHours(), name = s.greeting ?? greetingName(s.me)) =>
  `Good ${hour < 12 ? "morning" : hour < 18 ? "afternoon" : "evening"}${name ? ", " + name : ""}.`;

function headline(s, d) {
  const notes = d.notes.map(t => html`<p class="sub">${t}</p>`);
  if (d.kind === "first") return first(s, d.title);
  if (["quiet", "partial"].includes(d.kind)) return html`<div class="h-calm">
    <h1 id="homeGreeting"><span class="dim">${hello(s)}</span> ${d.title}</h1>${notes}
    ${desk(s, d.steps)}
    ${others(d.list, s.now)}</div>`;
  const stopped = d.kind === "stop", step = d.step, q = d.first;
  const action = stopped ? ["See what stopped", stops] : step ? ["Carry out the plan", planUrl(step)] : [q.button, q.to];
  return html`<div class="h-main"><div class="h-say">
    <h1 id="homeGreeting"><span class="dim">${stopped ? stopTitle(s) : hello(s)}</span> ${d.title}</h1>
    <p class="sub">${stopped ? stopWords(s) : step ? `The plan for ${step.name} has enough approvals.`
      : `First, ${q.title}. ${q.note} ${deadline(q.expiresTs, s.now)}.`}</p>${notes}
    <div class="actions">${btn(action[0], { to: action[1], go: true, cls: "big" })}
    ${btn(stopped ? "See what they did today" : "All requests", { to: stopped ? "./evidence" : "./approvals", quiet: true })}</div></div>
    ${stopped ? html`<div class="h-pic h-stop" data-lamp>${ico("stopped", 220)}</div>` : scene(step || q, s.now)}
    <div class="h-rest">${others(stopped ? d.list : d.rest, s.now)}${!stopped && chatRole(s.me)?.to !== "./approvals" && ask(s.me, false)}</div></div>`;
}

function money(u) {
  if (u?.known !== true || !u.window || ![u.day, u.company, u.model].every(Array.isArray)) return html`<div class="h-cost" id="cost"><h3>AI this month</h3><p>${u === undefined ? "Reading costs…" : u?.reason || "Cost is not known."}</p></div>`;
  if (u.total?.requests === 0) return html`<div class="h-cost" id="cost"><h3>AI this month</h3>${emptyMonth()}
    <p>Nothing asked yet this month.</p><a href="./integrations">See what each AI costs</a></div>`;
  const top = Math.max(...u.day.map(b => b.usd ?? 0), 0.01);
  return html`<div class="h-cost" id="cost"><h3>AI this month</h3><p class="h-big num">${cost(u.total)}</p>
    ${u.day.some(b => b.usd > 0) && html`<span class="bars" aria-hidden="true">${u.day.map(b => html`<i style="--v:${(b.usd ?? 0) / top}"></i>`)}</span>`}
    <p class="small soft">Estimate through ${stamp(Date.parse(u.window.until))}. ${u.note}</p>
    <details id="prices"><summary>See what each AI costs</summary>${[...u.company, ...u.model, ...u.day].map(b => html`<p>${b.key} · ${cost(b)}</p>`)}
    <p>${u.leftOut} questions from tests left out.</p></details></div>`;
}

const at = ts => { const t = new Date(ts); return (t.getHours() * 60 + t.getMinutes()) / 14.4; };
export function lanes(s, list, link = agentUrl) {
  return html`<div class="h-lanes" style="--now:${at(s.now)}"><p class="h-clock num"><b>${clock(s.now)}</b></p>
    <ul>${!list.length && s.today?.complete && html`<li class="h-row"><span class="h-who">Nothing happened yet today.</span>
      <span class="h-lane"><span class="h-bar"></span></span></li>`}${list.map(a => html`<li><a class="h-row" href="${link(a.agentId)}">
      <span class="h-who"><strong>${a.name || a.agentId}</strong><span>${a.say || records(a.lastSeenTs, s.now)}</span></span>
      <span class="h-lane"><span class="h-bar" style="--h:${at(s.now)}">${(a.spans ?? []).map(span =>
        html`<i style="--a:${at(span.from)};--b:${at(span.to)}"><span class="sr">${clock(span.from)} to ${clock(span.to)}</span></i>`)}</span></span>
      ${Number.isInteger(a.changes) && (a.changes + a.asked + a.refused > 0) && html`<span class="tiny">${a.changes} changes · ${a.asked} requests · ${a.refused} refused</span>`}</a></li>`)}</ul>
    <p class="h-hours num" aria-hidden="true">${["00", "04", "08", "12", "16", "20", "24"].map(h => html`<span>${clock(`2026-01-01T${h}:00`)}</span>`)}</p></div>`;
}

function today(s) {
  const rows = new Map((s.agents ?? []).map(a => [a.agentId, a]));
  for (const work of s.today?.agents ?? []) rows.set(work.agentId, { ...rows.get(work.agentId), ...work });
  const list = [...rows.values()].map(a => {
    const last = s.inventory?.lastSeenKnown || a.spans?.length ? a.lastSeenTs : undefined;
    const time = Number.isFinite(last) && last <= s.now && new Date(last).toDateString() === new Date(s.now).toDateString()
      ? "Last record " + clock(last) : records(last, s.now);
    const status = a.say === "Connection ended" || a.say === "Connection changed" ? a.say : "Only watched";
    return a.watched ? { ...a, say: status + ". " + time + "." } : a;
  });
  return html`<section class="h-today"><header><h2>Today</h2>${btn("All agents", { to: "./fleet" })}</header>
    ${s.runtime?.working > 0 && html`<a class="h-more" href="./agent-runs?agent=${encodeURIComponent(s.id)}">${s.runtime.working} ${s.runtime.working === 1 ? "thing works" : "things work"} now</a>`}
    ${projects(s).filter(p => p.hold).map(p => html`<a href="${planUrl(p)}">${p.name} is on hold. ${p.holdReason}</a>`)}
    ${[...rows.values()].filter(a => a.alert || a.stopped).map(a => html`<a class="h-more" href="${agentUrl(a.agentId)}">${a.name} · ${a.alert || a.say}</a>`)}
    ${s.reports?.incidents?.map(r => html`<a class="h-more" href="${installed("incident") ? "./incident?id=" + encodeURIComponent(r.incidentId) : "./monitoring?agent=" + encodeURIComponent(r.agentId)}">${r.title} · ${stamp(r.createdTs)}</a>`)}
    ${s.reports?.unsigned?.count > 0 && html`<p>AMC also found unsigned reports. Check them before relying on them.</p>`}
    ${s.reports === null && html`<p>AMC could not read the reports.</p>`}
    <div class="h-work"><div>${s.today && (list.length > 0 || s.today.complete) && lanes(s, list)}
      ${!s.today?.complete ? html`<p class="soft">${s.today === undefined ? "Reading today’s records…" : "AMC could not check all of today’s records."}</p>`
        : list.some(a => a.spans?.length) && html`<p class="soft">Bars show the time from the first record to the last. There may be gaps.</p>`}
      <a href="./evidence">See everything that was recorded</a></div>${money(s.usage)}</div></section>`;
}

function activation(setup, id) {
  const a = setup?.activation;
  if (!a) return "";
  if (a.integrity?.valid === false || !a.progress || !Array.isArray(a.milestones)) return html`<p>AMC could not check the setup records.</p>`;
  const command = a.nextAction?.command;
  const allowed = command === `amc connect --agent ${id} --mode supervise` ||
    command === `amc connect hooks install --provider <claude-code|gemini-cli|pi> --agent ${id} --mode control`;
  return html`<h2>What AMC could check</h2>
    <p>${a.progress.completed} of ${a.progress.total} complete. Ready means the setup is in place. Complete means AMC checked the result.</p>
    <ul>${a.milestones.map(row => {
      const path = row.evidence?.studioPath;
      return html`<li><strong>${row.label} · ${row.status.toLowerCase()}</strong><p>${row.summary}</p>
        ${row.evidence?.standIn && html`<p>Made-up data. No AI ran.</p>`}
        ${path?.startsWith("/console/evidence?") && btn("View the signed record", { to: "." + path.slice(8) })}</li>`;
    })}</ul>
    ${a.nextAction && html`<p>${a.nextAction.label}</p>${allowed && cmd(command, a.nextAction.label)}`}`;
}

function connections(s) {
  const connect = `amc connect --agent='${s.id}'`;
  const guide = `amc --agent='${s.id}' agent-loop guide`;
  return html`<details id="firstUseConnect"><summary>Watch an agent I already use</summary>
    <p>Run a command in the workspace terminal. Connecting can create a lease. Copying a command changes nothing.</p>
    ${[[connect, "Copy connection command"], [guide, "Copy guide command"]].map(([command, label]) =>
      html`<div class="actions"><code>${command}</code>${btn(label, { act: "amc-copy", val: command })}</div>`)}
    ${btn("Open connections", { to: "./integrations" })}</details>`;
}

function apiExamples(s) {
  if (!s.base || /[\x00-\x20"\\$`]/.test(s.base) || demo(s.me)) return "";
  const header = ' -H "x-amc-admin-token: <admin-token>"';
  return html`<details id="apiExamples"><summary>API quickstart</summary>
    <p>These examples need a local admin token. Keep it private. The quick score is preliminary and cannot replace the signed assessment.</p>
    ${cmd(`curl -s "${s.base}status"${header}`, "Studio status")}
    ${cmd(`curl -s "${s.base}api/v1/score/latest?agentId=${encodeURIComponent(s.id)}"${header}`, "Latest diagnostic file")}
    ${cmd(`curl -s "${s.base}api/v1/score/quickscore" -H "content-type: application/json"${header} -d '{"answers":{"AMC-1.1":2,"AMC-2.1":2,"AMC-3.1.1":2,"AMC-4.1":2,"AMC-5.1":2}}'`, "Try a quick score with sample answers")}
    <p>OpenAPI · <code>${s.base}openapi.json</code></p></details>`;
}

function more(s, d) {
  if (demo(s.me)) return s.me.a4Preview && html`<section class="pane h-pack">
    <div><h2>Choose your field of work</h2><p>Pick a field to see a task an agent could do.</p>
      <div id="homeIndustry" aria-busy="true"></div></div>
    <div class="paper" id="homePreview" aria-live="polite"></div></section>`;
  const doors = ["quiet", "partial"].includes(d.kind);
  return html`${doors && shelf(s)}<details id="homeOptions" class="h-extra"><summary>More</summary><div class="h-links">
    ${d.kind !== "first" && !doors && html`<a id="homeRunTile" href="${sample(s)}">See an agent at work</a>${builder(s) && build()}`}
    ${s.options && html`<a id="a4NavLink" href="./a4">All plans</a>`}
    ${builder(s) && owner(s.me) && html`<a id="homeTrial" href="./a4?try=1">Try a guided example</a>`}
    ${builder(s) && html`<a href="./industrypacks">Explore industry packs</a>`}
    <a href="${agentUrl(s.id)}">Check my agent</a><a id="guideOpenLink" href="./home?guide=1">How AMC works</a>
    <a href="../trace-reviews">My review assignments</a>
    ${owner(s.me) && html`<a href="../trace-investigation?agent=${encodeURIComponent(s.id)}">Investigate project traces</a>`}
    <a href="./chat?agent=${encodeURIComponent(s.id)}&amp;chat=new&amp;folder=1">Start a chat with a folder</a>
    ${connections(s)}
    <details id="homeMore"><summary>Workspace setup and score</summary>
      <div id="homeAssessment">${summary(s, 2)}<a href="${agentUrl(s.id)}">Open the agent</a></div>
      ${activation(s.setup, s.id)}
      ${s.setup?.state?.steps?.map(step => html`<p>${step.label || step.id} · ${step.status} ${step.summary}</p>`)}
      ${s.setup === null && html`<p>AMC could not read the setup steps.</p>`}
      ${!s.host && !s.offline && !demo(s.me) && s.me.roles.some(r => ["OWNER", "OPERATOR"].includes(r)) &&
        html`<button class="btn" id="studioRunOnboarding" type="button" data-act="baseline">Run baseline</button>`}</details></div>
    <div class="pro"><h2>Last records</h2>${s.today?.last?.map(r => html`<p>${clock(r.ts)} · ${r.agentId} · ${r.what} · ${r.by}</p>`)}
    ${d.list.length > 0 && html`<h2>Decisions</h2>${others(d.list, s.now)}`}
    ${apiExamples(s)}
    ${s.options && cmd("amc a4 list", "See your projects")}
    ${cmd(`amc approvals list --agent ${s.id} --status pending`, "Open requests")}</div></details>`;
}

export function view(s) {
  const problem = blocked(s, "Home");
  if (problem) return problem;
  if (s.me.thisComputer) return html`${chatsHere(s).length ? again(s) : first(s, "Welcome to AMC.")}${tip(s)}`;
  const d = day(s), two = s.house?.approvals?.askTwoAgain, asks = owner(s.me) && two?.length > 0 && two;
  return html`<div class="h-page ${s.offline ? "stale" : ""}" id="homeStart" data-a4-access="${owner(s.me) ? "owner" : "operator"}">
    ${notices(s)}${asks && ownYesQuestion(asks, s.writing)}${headline(s, d)}${companyLine(s.company?.message)}
    ${d.kind === "first" ? !demo(s.me) && money(s.usage) : html`<div id="homeSince">${sinceCard(s)}</div>${today(s)}`}${more(s, d)}${
      (d.kind === "first" || d.kind === "quiet" && !d.steps && !asks) && tip(s)}${(!demo(s.me) || s.offline || s.kill === null) && update(s)}</div>`;
}
