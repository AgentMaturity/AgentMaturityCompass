import { day } from "../look/dates.js";
import { wayOut } from "../look/parts/aiRules.js";
import { emptyMonth } from "../look/parts/emptyMonth.js";
import { chatRole } from "../self/facts.js";
import { html } from "../look/html.js";
import { btn, cmd, seg } from "../look/kit.js";
import { needle } from "../look/icons.js";
import { canManage } from "./review.js";
import { keepMyWork } from "../look/parts/account.js";
import { table } from "../look/parts/table.js";
import { installed } from "../home/routes.js";
import { amount, buckets, count, skills, stopped, when } from "./facts.js";
import { lede, plug } from "./parts.js";
import { skillBox, twoBoxes } from "./art.js";

const groups = [
  ["AIs that AMC asks", "key", "An AI", "./connect?what=ai"],
  ["Programs that work by themselves", "terminal", "An agent I already have", "./connect?what=agent"],
  ["What agents may use", "folder", "A tool for agents", "./connect?what=tool"],
  ["How AMC tells people", "bell", "Messages to people", "./integrations?view=messages"]
];

function group(i, list, known, s) {
  const [title, icon, name, to] = groups[i], side = i ? "out" : "in", later = i > 0 && s.me.thisComputer;
  const next = later ? "This needs an account." : !s.connect ? "None connected." : "Connect";
  return html`<section aria-labelledby="l-g-${i}"><h2 id="l-g-${i}">${title}</h2>
    ${list.map(c => html`${plug(c, side)}${c.blocked && wayOut(c, s.me.roles.includes("OWNER"))}`)}
    ${!list.length && (known || later ? plug({ icon, name, to: s.connect && !later && to, text: next, free: true }, side)
      : html`<p class="soft">${i === 1 && !s.health ? "Checking records…" : "Not known."}</p>`)}</section>`;
}

function strip(list) {
  return html`<section class="l-strip"><span class="l-mini" aria-hidden="true">${list.slice(0,6).map(() => html`<i></i>`)}
    ${list.length < 2 && html`<i class="l-no-ai"></i>`}</span>
    <h2>${list[0]?.rank === 1 ? `Your first choice is ${list[0].ai}.` : "Your AIs"} <span>For your own chats.</span></h2>
    ${btn("Put them in order", { to: "./integrations?view=ais" })}</section>`;
}

const byKind = [["company", "AI company"], ["model", "Model"], ["agent", "Agent"], ["day", "Day"]];
function money({ usage, by = "company", now }) {
  if (!usage?.known) return html`<p class="soft">${usage === undefined ? "Checking cost…" : usage?.reason ?? "The cost is not known."}</p>`;
  const days = [...usage.day].sort((a,b) => a.key.localeCompare(b.key));
  const empty = usage.total.requests === 0;
  const high = Math.max(0, ...days.map(d => d.usd ?? 0));
  const rows = by === "company" ? buckets(usage.company) : usage[by] ?? [];
  const since = new Date(usage.window?.since ?? now);
  const first = !Number.isFinite(since.getTime()) ? "" : `${since.getFullYear()}-${String(since.getMonth()+1).padStart(2, "0")}-01`;
  return html`<section class="l-money pane"><div class="l-sum"><h2>AI cost, day by day</h2>
    ${empty ? html`<p>Nothing asked yet this month.</p>` : html`<p class="l-big num">${amount(usage.total)}</p><p>This month${usage.window && ` through ${when(usage.window.until, now)}`}</p>`}</div>
    ${empty ? emptyMonth() : days.length > 0 && html`<div><div class="l-days" role="img" aria-label="${days.map(d => `${d.key} ${amount(d)}`).join(", ")}">
      ${days.map(d => html`<i class="${d.usd == null ? "unknown" : ""}" style="grid-column:${Number(d.key.slice(-2))};--v:${high && d.usd/high}"
        data-tip="${d.key} · ${amount(d)}"></i>`)}</div><div class="l-axis">${first}</div></div>`}
    ${!empty && html`<p class="l-foot soft">${usage.total.estimate && "Estimates use AMC’s price list. "}${usage.total.unknownRequests > 0 && "Some prices are missing. "}
    Web searches, pictures, test runs, work AMC only watches and questions from your own programs are left out.</p>`}
    <div class="pro l-by">${seg("by", by, byKind, "Show the cost by")}
    ${table([byKind.find(([k]) => k === by)[1], "Questions", "This month", "Share of known cost"], rows.map(r => [
      r.key, r.requests, amount(r), r.usd === 0 && !r.unknownRequests ? "None" : usage.total.usd > 0 && Number.isFinite(r.usd) ? `${Math.round(100*r.usd/usage.total.usd)}%` : "Unknown"]))}
    ${first && cmd(`amc usage --since ${first} --by ${by === "company" ? "provider" : by}`, "This month")}</div></section>`;
}

const REVIEW = { changed: "Changed since review", reviewed: "Reviewed", "not-here": "Not allowed in this folder yet",
  "not-trusted": "This computer does not trust the folder yet" };
const reviewOf = row => REVIEW[row.state] ?? "Waiting for review";
function inventory({mcp,passes,now,pro}, prepared) {
  const attention = mcp && (mcp.problems.length > 0 || mcp.servers.some(row=>row.state !== "reviewed"));
  if (!pro) return html`${attention && html`<section class="block"><h2>Check your tool programs</h2>
    ${mcp.servers.filter(row=>row.state !== "reviewed").map(row=>html`<p>${row.id} · ${reviewOf(row)}</p>`)}
    ${mcp.problems.map(row=>html`<p>AMC could not read ${row.id || "a program"} in ${row.scope}.</p>`)}
    ${btn("See your tool programs",{to:"./integrations?view=servers"})}</section>`}
    ${passes?.warning && html`<p role="status">${passes.warning}</p>`}`;
  return html`${prepared.length > 0 && html`<section class="block"><h2>Folders AMC prepared</h2>
    ${prepared.map(place=>plug(place))}</section>`}
    ${mcp && html`<section class="block"><h2>Saved tool programs</h2>
    ${mcp.servers.length ? table(["Program","Where","Review","Tools"],mcp.servers.map(row=>
      [row.id,row.scope,reviewOf(row),row.tools.join(", ") || "None"]))
      : html`<p>No saved program found.</p>`}
    ${mcp.problems.map(row=>html`<p>AMC could not read ${row.id || "a program"} in ${row.scope}.</p>`)}</section>`}
    ${passes === null ? html`<p>AMC could not check the passes.</p>` : passes && html`<section class="block"><h2>Passes for agents</h2>
      ${!passes.complete && html`<p>AMC cannot list every older pass.</p>`}${passes.warning && html`<p>${passes.warning}</p>`}
      ${table(["Agent","What it covers","End","Pass"],passes.leases.map(row=>[row.agentId,row.scopes.join(", "),
        row.revoked ? "Taken back" : when(row.expiresTs,now),row.leaseId]))}</section>`}`;
}

function ways(s) {
  const { ports } = s;
  const { host, apiPort, gatewayPort } = ports?.studio ?? {};
  const at = host?.includes(":") ? `[${host}]` : host;
  return html`<section class="pro block"><h2>Ways in for your own programs</h2>
    ${host && apiPort && gatewayPort ? table(["Address", "What it is for", "What it needs"], [
      [`${at}:${gatewayPort}`, "Ask an AI", "A pass for AI questions"],
      [`${at}:${apiPort}/toolhub`, "Ask for a tool", "A pass for tools"],
      [`${at}:${apiPort}/v1/traces`, "Report what a program did. AMC did not see it itself.", "A pass for traces"],
      [`${at}:${apiPort}/api/v1`, "Read AMC’s records", "A pass that can only read, or a person’s sign-in"]
    ]) : html`<p>${ports === null ? "AMC could not read the addresses." : "Checking addresses…"}</p>`}
    <div class="actions">${canManage(s) && btn("Let my program read", { to: "./integrations?view=passes" })}${btn("Tools and open requests", { to: "./toolhub" })}${btn("Give an agent a pass for its work", { to: "./leases" })}
    ${btn("Add-ons", { to: "./plugins" })}</div>
    ${cmd("amc credentials list", "Names of keys")}
    ${cmd("amc connect --print-env --runtime otel", "What a program needs for traces")}</section>`;
}

function nowWatching(p) {
  if (!p.h || p.problem || p.waiting) return p.text;
  if (!p.installed) return "Not watched";
  const end = p.h.installation.expiresAt;
  return end ? "Watched until " + day(end, { year: false }) : "Watched";
}

function programs(list, now, pro, connect) {
  return html`<section class="block l-programs"><h2>Programs AMC can watch</h2>
    <p class="soft">Another program reported these actions. AMC did not see them itself.</p>
    ${table(["Program", "What AMC can do", pro ? "Watching now" : "Now", pro ? "Last verified event" : "Last action"], list.map(p => {
      const last = p.h?.evidence.lastEvent;
      const link = !connect ? p.name : html`<a href="./connect?what=agent&amp;app=${p.provider}">${p.name}</a>`;
      if (!pro) return [link,p.control ? p.controlLabel : "Watch",nowWatching(p),
        last ? `${last.eventType} · ${when(last.observedAt,now)}` : "None yet"];
      return [link, p.modes,
        p.installed && !p.waiting ? html`${p.h.mode === "control" ? p.controlLabel : "Only watch"} · ${p.text}` : p.text,
        last ? `${last.eventType} · ${when(last.observedAt, now)}` : "No verified event"];
    }))}</section>`;
}

function boxes(s) {
  return html`<section class="l-shelf" aria-label="What all your AIs can use">
    ${installed("skills") && html`<a class="l-thing" href="./skills">${skillBox(s.skills?.skills?.filter(k => k.state !== "refused") ?? [])}
      <span class="l-wayt"><strong>${s.skills === undefined ? "Looking at your skills…" : skills(s.skills?.skills)}</strong>Open the box</span></a>`}
    <a class="l-thing" href="${installed("bring") ? "./bring" : "./connect?what=bring"}">${twoBoxes(false)}
      <span class="l-wayt"><strong>Bring your things from another assistant.</strong>Skills and settings. See what can come first.</span></a></section>`;
}

export function board(s, { ai, watched, places, channels, missing, known }) {
  // Programs, folders and messages belong to people with an account. Before that, their places stand empty.
  const prepared = places.filter(p=>p.icon === "folder" && ["./workspace/**","./workspace/output/**"].includes(p.path));
  const groupsNow = s.me.thisComputer ? [ai, [], [], []] : [ai, watched.filter(p => p.installed), places.filter(p=>!prepared.includes(p)), channels.filter(c => c.enabled && !c.example)];
  const total = groupsNow.flat().length, partial = missing.length || !(s.me.thisComputer ? known[0] : known.every(Boolean));
  const first = s.connect && !partial && total === 0;
  const heading = partial ? "Your connections." : first || s.connect && !ai.length ? "Connect your first AI." : `${count(total,"connection")}.`;
  const stop = stopped(s);
  const notice = stop === "Stopped" ? "No agent may use them now." :
    stop === "Only reading" ? "Agents may read and ask an AI. AMC refuses every change." : "";
  const start = s.me.thisComputer || (!ai.length && s.keys);
  const chat = !chatRole(s.me);
  return html`<div class="title-row l-top">${lede(notice || heading, "",
    "AMC works between your agents and what they use." + (first ? "" : " Open a connection to see the details."))}
    ${!s.connect ? html`<p>${s.note}</p>` : btn(start ? "Connect an AI" : "Connect something", { to: start ? "./connect?what=ai" : "./connect", go: true, icon: "plus" })}</div>
    <div class="l-board"><svg class="l-wires" aria-hidden="true"></svg>
    <div class="l-bank l-in">${group(0, ai, known[0], s)}</div>
    <div class="l-mid"><div class="l-hub" aria-hidden="true"><span class="l-lamp" data-lamp="1"></span>${needle(112)}</div>
    <p class="l-under">${s.me.thisComputer ? "For your chats" : s.usage === undefined ? "Checking cost…" : amount(s.usage?.total)}</p></div>
    <div class="l-bank">${[1,2,3].map(i => group(i, groupsNow[i], known[i], s))}</div>${ai.length > 0 && strip(ai)}</div>
    <div class="actions">${chat && btn(ai.length ? "Ask it something" : "Ask a question", { to: "./chat?chat=new" })}${chat && !s.me.thisComputer && btn("Give an agent a job", { to: "./a4?new=1" })}
    ${!s.me.thisComputer && btn("Messages to people", { to: "./integrations?view=messages" })}
    ${s.me.roles.includes("OWNER") && s.connect && html`${btn("Tool programs", { to: "./integrations?view=servers" })}${btn("Web search", { to: "./integrations?view=ais#web-search" })}`}</div>
    ${keepMyWork(s.me)}
    ${!s.me.thisComputer && html`${s.status?.signature?.reason === "integrations config missing" && html`<p class="pro">To set up messages, run <code>amc integrations init</code> in this workspace.</p>`}
      ${s.me.roles.includes("OWNER") && boxes(s)}${money(s)}${programs(watched, s.now, s.pro, s.connect)}${inventory(s,prepared)}${ways(s)}`}`;
}
