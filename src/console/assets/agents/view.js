import { html } from "../look/html.js";
import { btn, cmd } from "../look/kit.js";
import { ico } from "../look/icons.js";
import { QUARTERS, dial } from "../look/parts/dial.js";
import { agentUrl, builder, demo, number, owner, workspaceStop } from "../home/facts.js";
import { blocked, demoRefused, jobDoor, notices, update } from "../home/common.js";
import { installed, stops } from "../home/routes.js";
import { agents, prepared } from "./facts.js";

function map(list) {
  return html`<div class="map simple-only" data-lamp=".9"><ol class="map-n">
    ${[...QUARTERS, "Live", "Only watched"].map((stage, i) => html`<li class="map-${i}"><strong>${stage}</strong>
      ${list.filter(a => a.field === stage).map(a => html`<a class="pin" href="${agentUrl(a.agentId)}"
        aria-label="${a.name}, ${stage}, ${a.say}"><i>${ico(a.stopped ? "stopped" : a.pending ? "approvals" : a.watched ? "eye" : "agents")}</i>
        <b>${a.name}</b></a>`)}</li>`)}</ol></div>`;
}

function group(title, list) {
  return list.length > 0 && html`<div><h2>${title}</h2>${list.map(a => html`<a class="row" href="${agentUrl(a.agentId)}">
    ${a.done !== null && !a.watched ? dial({ done: a.done, size: 50, id: a.agentId, look: a.stopped ? "stopped" : "",
      wait: a.pending && a.done < 32 ? [a.done] : [] }) : ico(a.watched ? "eye" : "agents", 32)}
    <span class="row-main"><strong>${a.name}</strong><span>${a.job}</span>
      ${a.done !== null && html`<span class="tiny">${a.live && a.done < 32 && "New version · "}${a.done} of 32</span>`}</span>
    <span class="chip">${a.say}</span></a>`)}</div>`;
}

function expert(list) {
  return html`<div class="pro"><p>A person recorded each live release. AMC did not see the launch.</p>
    <div class="a-table"><table><caption>Agents you can see</caption><thead><tr>
    ${["Agent", "State", "Step", "Last model", "Last record", "This month", "Owner and limits"].map(t => html`<th scope="col">${t}</th>`)}
    </tr></thead><tbody>${list.map(a => html`<tr>
    <th scope="row"><a href="${agentUrl(a.agentId)}">${a.name}</a><span class="tiny">${a.agentId}</span></th>
    <td data-label="State">${a.say} ${a.watched && `Watched in ${a.hooks.map(h => h.provider).join(", ")}`}</td>
    <td data-label="Step">${a.field} ${a.done !== null && `${a.done} of 32`}</td><td data-label="Last model">${a.lastModel || "Unknown"}</td>
    <td data-label="Last record">${a.last}</td><td data-label="This month">${a.price}</td><td data-label="Owner and limits">${a.owner || "Owner unknown"}
      ${a.budget && html`<p>${a.budget.maxLlmTokensPerDay} tokens a day · ${a.budget.maxCostUsdPerDay == null ? "No dollar limit" : `$${a.budget.maxCostUsdPerDay} a day`}${a.budget.inherited && " (shared default)"}</p>`}
      ${a.missing?.length > 0 && html`<p>Missing · ${a.missing.join(", ")}</p>`}</td></tr>`)}</tbody></table></div>
    ${cmd("amc fleet status --inventory", "List agent details")}</div>`;
}

function tools(s) {
  return html`<section class="a-list"><h2>Inventory and shared work</h2>
    <div class="actions">${["CSV", "JSON"].map(type => html`<button id="save${type}" class="btn" type="button" data-act="download" data-val="${type}">Download as ${type}</button>`)}
    ${btn("Firewall", { to: "./firewall" })}</div>
    <details id="team"><summary>Runs together and who hands work to whom</summary>
    ${s.team === undefined ? html`<button class="btn" id="readTeam" type="button" data-act="team">Read shared work</button>` :
      s.team.map(part => html`<details><summary>${part.title}</summary><pre>${part.text}</pre></details>`)}</details>
    <div id="stops"><h2>Stops</h2>
    ${!installed("stop-all") && html`<p>Open an agent to check its stops. Workspace stops are shown above.</p>`}
    ${s.kill?.kills?.filter(k => k.signature && k.signature !== "unsigned").map(k => html`<p>${k.scope.id} · ${k.reason}</p>`)}</div></section>`;
}

function empty(s) {
  const canBuild = builder(s);
  return html`<header class="w-top lede"><h1>No agent yet</h1>
    <p class="sub">Your agents will appear here. See what each one does and when it needs you.</p>
    ${!canBuild && html`<div class="actions">${demo(s.me)
      ? btn("See an agent at work", { go: true, to: "./native-tasks?agent=default&sample=1" })
      : btn("See the records", { go: true, to: "./evidence" })}</div>`}</header>
    ${canBuild && html`<nav class="w-shelf" aria-label="Ways to start"><i class="w-ledge" aria-hidden="true"></i>
      ${jobDoor(true)}
      <a class="w-stand" href="./connect?what=agent"><span class="w-name"><strong>Connect an agent you have</strong>
        <small>See what your program reports</small></span>
        <span class="w-art" aria-hidden="true"><span class="w-bx"><i class="paper w-pg w-pa"></i><i class="paper w-pg w-pb"></i>
        <i class="paper w-pg w-pc"></i><i class="w-fa"><i class="paper"></i></i><i class="w-fb">${ico("connections", 74)}</i></span></span></a>
    </nav>`}`;
}

function heading(s, list) {
  const stopped = workspaceStop(s.kill);
  const count = list.length;
  const title = !s.inventory && !count ? "Agents" : `${number(count)} agent${count === 1 ? "" : "s"}.`;
  const totals = [`${list.filter(a => a.live).length} live`, `${list.filter(a => a.stopped).length} stopped`,
    `${list.filter(a => a.watched).length} watched`, `${list.filter(a => a.project && !a.live && !a.watched).length} on their way`];
  return html`<div class="title-row"><div><h1>${title}</h1><p class="sub">${s.inventory && (s.projects || demoRefused(s)) ? `Visible to you · ${totals.join(", ")}.`
    : s.inventory === undefined ? "Reading the agent list…" : "Only the agents AMC could check are shown."}</p></div>
    <div class="actions">${owner(s.me) && !s.offline && installed("stop-all") && s.kill ?
      btn(stopped && stopped !== true ? "Open work again" : "Stop every agent", { to: stops, go: !!stopped, icon: "stopped" })
      : !owner(s.me) && html`<span>Only an owner can stop every agent.</span>`}
    ${builder(s) ? btn("New agent", { go: !stopped || !installed("stop-all"), to: "./a4?new=1", icon: "plus" })
      : btn("See the records", { to: "./evidence", go: !stopped || !owner(s.me) || !installed("stop-all") })}</div></div>`;
}

export function view(s) {
  const problem = blocked(s, "Agents");
  if (problem) return problem;
  const all = agents(s);
  const ready = all.find(a => prepared(s, a));
  const list = all.filter(a => a !== ready);
  const fresh = !list.length && s.inventory && (s.projects || demoRefused(s)) && s.kill && !s.kill.active && !s.offline;
  const ids = new Set(list.map(a => a.agentId));
  const other = s.inventory?.unregistered?.filter(a => !ids.has(a.agentId)).length;
  const work = list.filter(a => !a.project || a.live || a.watched);
  const way = list.filter(a => a.project && !a.live && !a.watched).sort((a, b) => b.done - a.done);
  return html`<div class="a-page ${s.offline ? "stale" : ""}">${notices(s)}${fresh ? empty(s) : heading(s, list)}
    ${s.projects && list.some(a => a.project || a.watched) && map(list)}
    ${list.length > 0 && html`<section class="simple-only a-list ${work.length && way.length ? "a-lists" : ""}">
    ${group("At work and watched", work)}${group("On their way", way)}</section>`}
    ${other > 0 && html`<details id="unregistered"><summary>Other names in the records (${other})</summary>
    <p>These names are outside the registry. AMC cannot stop them.</p>
    ${s.inventory.unregistered.filter(a => !ids.has(a.agentId)).map(a =>
      html`<p>${a.agentId} · ${a.lastModel || "Model unknown"}</p>`)}</details>`}
    ${ready && html`<div class="pro"><h2>Prepared by AMC</h2><a href="${agentUrl(ready.agentId)}">${ready.name}</a></div>`}
    ${list.length > 0 && expert(list)}${fresh ? html`<div class="pro">${tools(s)}</div>` : tools(s)}${update(s)}</div>`;
}
