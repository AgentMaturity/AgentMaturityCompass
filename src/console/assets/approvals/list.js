import { aiRequest } from "../home/facts.js";
import { html } from "../look/html.js";
import { btn, cmd, seg } from "../look/kit.js";
import { table } from "../look/parts/table.js";
import { seal } from "../look/parts/seal.js";
import { demo, stamp } from "../home/facts.js";
import { allowedSteps } from "../chat/allowed.js";
import { plainCode } from "../plainError.js";
import { answersPart, ideasPart } from "./earlier.js";
import { severalButton, severalView } from "./several.js";
import { closed, queue, safeId, vote, when } from "./facts.js";

const tabs = [["you", "For you"], ["asked", "You asked"], ["decided", "Decided"]];
const historyButton = () => html`<button id="approvalShowAll" class="btn" data-act="tab" data-val="decided">See what you decided</button>`;
const classes = ["READ_ONLY", "WRITE_LOW", "WRITE_HIGH", "DEPLOY", "SECURITY", "FINANCIAL", "NETWORK_EXTERNAL", "DATA_EXPORT", "IDENTITY"];
function search(s) {
  const filters = s.filters ?? {};
  const input = (label, name, type = "search") => html`<label>${label}
    <input id="approval${name}" name="${name}" type="${type}" maxlength="128" value="${filters[name] ?? ""}"></label>`;
  const choose = (label, name, options) => html`<label>${label}<select id="approval${name}" name="${name}">
    ${options.map(v => html`<option value="${v}" ${filters[name] === v && html`selected`}>${v ? plainCode(v) : "All"}</option>`)}
    </select></label>`;
  return html`<details class="d-more" ${s.searching && html`open`}><summary>Search and filter</summary>
    <p>Search the requests of one agent, including those other people answered.</p>
    <form id="approvalActivityFilters" data-act="search" class="d-fields">
    <label>Agent<input id="approvalAgent" name="Agent" required value="${filters.Agent || s.agent || "default"}"></label>
    ${input("Request ID", "ActivityQuery")}
    ${choose("Status", "Status", ["", "PENDING", "QUORUM_MET", "DENIED", "EXPIRED", "CANCELLED", "CONSUMED"])}
    ${choose("Approval rule", "ActionClass", ["", ...classes])}
    ${choose("Approval risk", "RiskTier", ["", "low", "medium", "high", "critical"])}
    ${choose("Mode", "EffectiveMode", ["", "SIMULATE", "EXECUTE"])}
    ${input("Created after", "CreatedAfter", "datetime-local")}${input("Created before", "CreatedBefore", "datetime-local")}
    ${choose("Order", "Order", ["newest", "oldest"])}${choose("Limit", "Limit", ["25", "50", "100", "200"])}
    <button id="approvalSearch" class="btn" type="submit">Search</button>
    <button id="approvalFiltersReset" class="btn quiet" type="button" data-act="reset">Reset</button></form>
    ${s.searching && results(s.activity, s.searchError)}</details>`;
}

function results(data, error) {
  const valid = data?.integrity?.valid === true && Array.isArray(data.requests) && data.agentId &&
    Number.isInteger(data.totalMatched) && data.returned === data.requests.length && data.returned <= data.totalMatched;
  return html`<p data-result id="approvalActivityIntegrity">${error || (valid ?
    data.returned + " of " + data.totalMatched + " matching requests shown. The signed list checks out." : "AMC could not check the signed list. These requests cannot be shown.")}</p>
    ${valid && table(["Request", "Rule", "State", "Asked"], data.requests.map(r => [
      html`<a href="./approvals?agent=${encodeURIComponent(data.agentId)}&approval=${encodeURIComponent(r.approvalRequestId)}">${r.approvalRequestId}</a>`,
      plainCode(r.actionClass), closed[r.status] || plainCode(r.status), stamp(r.createdTs)]))}`;
}

function paper(q, i, preview) {
  const front = !i;
  return html`<li class="d-slot" ${front && html`data-lamp="1.05"`} data-appr="${q.id}">
    <p class="d-time">${q.left}</p>
    <a class="d-q paper" href="${q.to}" aria-label="${q.button}" aria-describedby="d-title-${i}">
    <strong id="d-title-${i}">${q.title}</strong>
    ${i < 2 && html`<span>${q.people}</span>`}
    ${front && html`<span class="soft">${q.times}</span>
      ${q.needsSignature && html`<span>Needs your password again.</span>`}
      ${q.note && html`<span>${q.note}</span>`}
      ${q.summary && !aiRequest(q) && html`<span class="d-preview">${q.summary}</span>`}
      <span class="d-preview" data-preview="${q.id}">${preview?.id === q.id && preview.text}</span>
      <span class="btn go big">${q.button}</span>`}
    ${!front && html`<span class="small">${q.button}</span>`}</a></li>`;
}

function rows(items, s) {
  if (!items.length) return "";
  return html`<ol class="d-queue">${items.map(q => html`<li data-appr="${q.id}">
    <a href="${q.to}" class="d-q d-row"><span class="d-qt"><strong>${q.title}</strong>
      <span>${q.note} ${q.people}</span><span class="soft">${q.times} ${q.left}</span>
      ${q.needsSignature && html`<span>Needs your password again.</span>`}
      ${q.decided?.map(v => html`<span>${v.username} ${vote(v.decision)} · ${when(v.ts, s.now)}</span>`)}</span>
      ${s.tab === "decided" && closed[q.status] && q.decided?.length > 0 && seal({ size: 56, state: "grey", label: "Recorded decision" })}
      <span class="link">${q.button}</span></a></li>`)}</ol>`;
}

function example(sample) {
  return html`<div class="d-grid d-example">
    <div class="paper d-pad"><p class="d-to">Example question</p><p class="d-big">May I save this note?</p>
    ${!sample && html`<p class="soft">Made-up data. No AI ran.</p>`}</div><div class="pane d-pane" data-lamp>
    <h2>Your agents will ask you here.</h2><p>Read the whole request before you answer. Check back here. Some requests send no message.</p>
    ${sample ? btn("See an agent ask", { to: "./native-tasks?agent=default&sample=1", go: true })
      : btn("Open Agents", { to: "./fleet", go: true })}</div></div>`;
}

function forYou(q, s) {
  if (!q.all.length && !q.notes.length && !q.stopped) return example(false);
  return html`${q.stopped && html`<div class="pane d-pad"><p>Agents are stopped. Their requests can still expire.</p>
    ${btn("See what stopped", { to: "./stop-all" })}</div>`}
    ${s.several ? severalView(s) : q.mine.length > 0 && html`${severalButton(q)}${!q.group && html`<ol class="d-line">${q.mine.slice(0, 3).map((item, i) => paper(item, i, s.preview))}</ol>`}
      ${rows(q.group ? q.mine : q.mine.slice(3), s)}
      <div class="pro">${table(["Request", "Who can answer", "Ends"], q.mine.map(item =>
        [html`<a href="${item.to}">${item.title}</a> ${aiRequest(item) ? "" : item.toolName || ""}`, item.people, item.left]))}</div>`}
    ${q.rest.length > 0 && html`<h2>Other requests</h2>${rows(q.rest, s)}`}`;
}

export function listView(s) {
  if (!s.signedOut && demo(s.me)) return html`<section id="app" class="d-list"><h1>Approvals</h1>${example(true)}</section>`;
  if (s.signedOut || !s.waiting) return html`<h1>Approvals</h1><div class="pane d-pane" data-lamp>
    <p>${s.signedOut ? "You are signed out." : s.error || "Reading requests…"}</p>
    ${s.catalog ? btn("Check the update", { to: "./a4" }) : s.error && btn("Try again", { act: "reload" })}</div>`;
  const q = queue(s);
  const id = s.agent || q.all[0]?.agentId || "default";
  return html`<section class="d-list" id="app"><h2 class="sr">Approvals</h2>
    <div class="title-row"><h1 data-tell>${q.title}</h1>${seg("tab", s.tab, tabs, "Which approvals")}</div>
    ${s.agent && html`<p>Showing ${s.agent}. ${btn("All agents", { to: "./approvals" })}</p>`}
    ${s.error && html`<p role="alert">${s.error} This list is from ${stamp(s.now)}. ${btn("Refresh", { act: "reload" })}</p>`}
    ${q.notes.map(note => html`<p class="small">${note}</p>`)}
    ${q.last > 0 && html`<p data-range>Requests ${q.range}</p>`}
    ${s.tab === "you" && allowedSteps(s.allowed)}
    ${s.tab === "you" ? forYou(q, s) : q.all.length ? rows(q.all, s) : html`<p>No entries to show here.</p>`}
    ${q.last > 0 && html`<div role="group" class="actions" aria-label="Request groups">
      ${q.group > 0 && btn("Previous group", { act: "group", val: q.group - 1 })}
      ${q.group < q.last && btn("Next group", { act: "group", val: q.group + 1 })}</div>`}
    ${s.tab === "you" && ideasPart(s.teaching)}${s.tab === "decided" && answersPart(s.teaching)}
    ${s.tab === "you" && html`<div>${historyButton()}</div>`}
    ${search(s)}
    ${safeId(id) && cmd("amc approvals list --agent " + id + " --status pending", "Open requests for this agent. J and K move between requests. Enter opens one.")}
    ${s.tab === "you" && s.waiting.person && html`<a class="d-row" data-assignments href="../trace-reviews">My review assignments</a>`}
    <div class="d-links">${s.waiting.sources?.evidence !== "not_allowed" && btn("Requests for evidence", { to: "./auditRequests" })}
      ${btn("Held memory", { to: "./memory?agent=" + encodeURIComponent(id) })}
      ${btn("Warnings (experimental)", { to: "./advisories" })}${btn("Other problems", { to: "./operator-inbox" })}
      ${btn("Connections", { to: "./integrations" })}</div>
    ${q.limits.map(note => html`<p class="small">${note}</p>`)}</section>`;
}
