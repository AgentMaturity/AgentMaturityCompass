import { html } from "../look/html.js";
import { ico } from "../look/icons.js";
import { btn, cmd } from "../look/kit.js";
import { table } from "../look/parts/table.js";
import { owner } from "../self/facts.js";
import { family, approvals } from "../self/policy.js";
import { lead, waiting } from "../self/parts.js";
import { locked } from "../self/reads.js";
import { integrity, limits, limitRows, permitted, rules, toolsText } from "./facts.js";

const edit = s => owner(s.me) && !s.readOnly;
const number = n => n.toLocaleString("en-GB");

function pill(s, key, text) {
  if (text == null) return "an unknown number of";
  return html`<button type="button" class="y-pill" data-act="pill" data-val="${key}" aria-expanded="${String(s.open === key)}"
    aria-controls="drawer"><span>${rules[key] && html`<span class="sr">${rules[key].title} — </span>`}${number(text)}</span></button>`;
}

function choices(s) {
  const rule = rules[s.open], current = limits(s.config)[s.open];
  if (!rule || !Number.isFinite(current)) return "";
  const values = [...new Set([...rule.choices, current])].sort((a,b) => a - b);
  return html`<div class="y-scale" style="--v:${current / values.at(-1)}" aria-hidden="true"><i></i><i></i></div>
    <p>${s.open === "small" && "One saved page is a small change. "}At the limit AMC refuses the next one until midnight. It asks nobody. An owner can raise the limit.</p>
    ${edit(s) ? html`<p>Choosing another number saves and signs the whole limits file. Review the limits first.</p>
      <div class="pills y-answers">${values.map(v => html`<button type="button" class="pill" data-act="limit" data-val="${v}"
      aria-pressed="${String(current === v)}">${number(v)}</button>`)}</div>` : html`<p>Only an owner can change these numbers.</p>`}`;
}

function sets(s) {
  if (!s.packs) return html`<p role="status">${s.packs === null ? "AMC cannot read the rule sets now." : "Loading…"}</p>`;
  return html`<p>The risk level says how much harm a mistake could do. A rule set is a starting point. No lawyer or expert has checked it.</p>
    <dl class="y-sets">${s.packs.map(pack => html`<div><dt>${pack.name}</dt>
    <dd>${btn(`Compare ${pack.name}`, { act: "compare", val: pack.id })}<p>${pack.riskTier} risk. ${pack.description}</p></dd></div>`)}</dl>`;
}

function drawer(s) {
  if (!s.open || (s.open !== "sets" && !permitted(s.me))) return html`<div id="drawer" hidden></div>`;
  return html`<section id="drawer" class="pane y-drawer"><div class="head"><h2>${rules[s.open]?.question ?? "Start again from another rule set?"}</h2>
    ${btn("Close", { act: "pill", val: s.open })}</div>${s.open === "sets" ? sets(s) : choices(s)}</section>`;
}

function numbers(s) {
  if (!permitted(s.me)) return html`<p>Your role does not include the limits. An owner can show them to you.</p>`;
  const { asks, small, big } = limits(s.config);
  if (!Number.isFinite(asks)) return html`<p>AMC cannot read the limits now. Ask an owner to check them.</p>`;
  const exceptions = Object.keys(s.config.budgets.perAgent).filter(id => id !== "default");
  return html`<p class="y-about">For every agent without its own limits. These are the numbers in the file. This page cannot check its signature.</p>
    <p>An agent may ask an AI at most ${pill(s,"asks",asks)} ${asks === 1 ? "time" : "times"} a day.
    It may make ${pill(s,"small",small)} small ${small === 1 ? "change" : "changes"} and ${pill(s,"big",big)} bigger ${big === 1 ? "one" : "ones"}.
    At the limit, AMC refuses the next one.</p>
    ${exceptions.length > 0 && html`<p class="y-about">${exceptions.map(id => html`<bdi>${id}</bdi> has its own limits. `)}
    <a class="link" href="./budgets">Limits for one agent</a></p>`}`;
}

function files(s) {
  const rows = [["budgets.yaml","Not checked"], ["tools.yaml",integrity(s.tools?.integrity?.status)],
    ["action-policy.yaml",integrity(family(s.policy,"action-policy")?.integrity)],
    ["approval-policy.yaml",integrity(family(s.policy,"approval-policy")?.integrity)]];
  return html`<div class="card list y-files">${rows.map(([name, state]) => html`<div class="row">
    <code>.amc/${name}</code><span>${state}</span>
    <button type="button" class="icon-btn" data-act="amc-copy" data-val=".amc/${name}" aria-label="Copy the path .amc/${name}">${ico("copy")}</button></div>`)}</div>`;
}

export function view(s) {
  const pending = waiting(s, "House rules");
  if (pending) return pending;
  const rows = permitted(s.me) ? limitRows(s.config) : [];
  const newRules = family(s.policy,"approval-policy")?.integrity === "uninitialized";
  return html`${lead("House rules.", "AMC checks actions that pass through it.", "An agent can have its own numbers. AMC cannot stop an agent it only watches.")}
    ${s.readOnly && html`<p role="alert">${s.problem || locked}</p>`}
    <div class="y-text" data-lamp>${numbers(s)}
    ${s.open !== "sets" && drawer(s)}
    ${s.message && html`<div class="y-said" data-result><p>${s.message}</p>
    ${s.undo && edit(s) && btn("Put it back", { act: "undo" })}</div>`}
    <p>${toolsText(s.tools)} <a class="link" href="./toolhub">See tools</a></p>
    <p>AMC hides the keys and passwords it recognises. It can miss a name. <a class="link" href="./firewall">Traffic filter</a></p>
    <p>A chat can use AI accounts connected in AMC.</p>
    <p>${s.history ?? "Looking for the last rule set…"} ${pill(s,"sets","See rule sets")}</p>
    ${s.open === "sets" && drawer(s)}</div>
    <div class="actions">${btn("See who decides what", { to: "./users", go: true })}${btn("See all agents", { to: "./fleet" })}
    ${btn("Policy packs", { to: "./policypacks" })}</div>
    <section class="block"><h2>Who must say yes</h2>${approvals(s.policy)}
      ${edit(s) && newRules && s.me.nativeCsrfToken && btn("Set up approval rules", { act: "setup" })}</section>
    <section class="pro block">${rows.length > 0 && html`<h2>Every limit for one agent</h2>
    <div class="card">${table(["Limit","A day","A minute"],rows)}</div>`}<h2>Files</h2>${files(s)}</section>
    ${cmd("amc policy controls","Rules for actions, approvals and text checks.")}
    ${cmd("amc budgets status --agent <id>","What one agent used today, next to its limits.")}
    ${cmd("amc budgets sign","Sign the limits after checking them.")}${cmd("amc tools sign","Sign the tool list after checking it.")}
    ${cmd("amc fix-signatures","Sign the gateway file, the action rules, the tools and the agent lists again.")}
    ${cmd("amc residency status","Check where data may go.")}${cmd("amc residency init --file <yaml>","Write and sign the list of allowed places.")}`;
}
