import { ownYesQuestion } from "../aiRules/ownYes.js";
import { html } from "../look/html.js";
import { ico } from "../look/icons.js";
import { btn, cmd } from "../look/kit.js";
import { table } from "../look/parts/table.js";
import { owner } from "../self/facts.js";
import { approvals } from "../self/policy.js";
import { lead, waiting } from "../self/parts.js";
import { locked } from "../self/reads.js";
import { smallChangesPart } from "../approvals/smallChanges.js";
import { markedPaper } from "../make/switchOn.js";
import { aiPaper, whereOf } from "../make/switchView.js";
import { kindsPart } from "./kinds.js";
import { offer } from "./larger.js";
import { signaturesPart } from "./signatures.js";
import { aiRequestText, aiStatus, common, destinations, integrity, lastSet, least, limitRows, number, priceWarning, rules, toolsText, traffic } from "./facts.js";

const edit = s => owner(s.me) && !s.readOnly;

function pill(s, key, text) {
  if (text == null) return "an unknown number of";
  return html`<button type="button" class="y-pill" data-act="pill" data-val="${key}" aria-expanded="${String(s.open === key)}"
    aria-controls="drawer"><span>${rules[key] && html`<span class="sr">${rules[key].title} — </span>`}${number(text)}</span></button>`;
}

function daily(s) {
  const numbers = common(s.house);
  return { asks: numbers?.questionsPerDay, tokens: numbers?.tokensPerDay, small: numbers?.actionsPerDay?.WRITE_LOW, big: numbers?.actionsPerDay?.WRITE_HIGH };
}

function choices(s) {
  const rule = rules[s.open], current = daily(s)[s.open];
  if (!rule || !Number.isFinite(current)) return "";
  const values = [...new Set([...rule.choices, current])].sort((a,b) => a - b);
  return html`<div class="y-scale" style="--v:${current / values.at(-1)}" aria-hidden="true"><i></i><i></i></div>
    <p>${s.open === "small" && "One saved page is a small change. "}${s.open === "tokens" && "An AI reads and writes text in small pieces, called tokens. A page has about 700. "}At the limit AMC refuses the next one until midnight. It asks nobody. An owner can raise the limit.</p>
    ${s.draft != null ? html`<label>Your number <input id="attempt" name="attempt" readonly value="${s.draft}"></label>
      ${btn("Open it again", { act: "pill", val: s.open })}` : edit(s) && s.digest ? html`<p>Choosing another number saves and signs the whole limits file. Review the limits first.</p>
      <div class="pills y-answers">${values.map(v => html`<button type="button" class="pill" data-act="limit" data-val="${v}"
      aria-pressed="${String(current === v)}">${number(v)}</button>`)}</div>
      <form data-act="customLimit" class="actions"><label>Another number <input type="number" required min="${least(s.open)}"
      id="dailyNumber" name="number" value="${current}"></label><button type="submit" class="btn">Save limit</button></form>` :
      html`<p>${edit(s) ? "AMC cannot check the limits file. Open this page again." : "Only an owner can change these numbers."}</p>`}`;
}

function sets(s) {
  if (!s.packs) return html`<p role="status">${s.packs === null ? "AMC cannot read the rule sets now." : "Loading…"}</p>`;
  return html`<p>The risk level says how much harm a mistake could do. A rule set is a starting point. No lawyer or expert has checked it.</p>
    <dl class="y-sets">${s.packs.map(pack => html`<div><dt>${pack.name}</dt>
    <dd>${btn(`Compare ${pack.name}`, { act: "compare", val: pack.id })}<p>${pack.riskTier} risk. ${pack.description}</p></dd></div>`)}</dl>`;
}

function drawer(s) {
  if (!s.open) return html`<div id="drawer" hidden></div>`;
  return html`<section id="drawer" class="pane y-drawer"><div class="head"><h2>${rules[s.open]?.question ?? "Start again from another rule set?"}</h2>
    ${btn("Close", { act: "pill", val: s.open })}</div>${s.open === "sets" ? sets(s) : choices(s)}</section>`;
}

function numbers(s) {
  if (s.house?.limits?.state === "not signed") return html`<p>AMC cannot check the limits file. Ask an owner to check it.</p>`;
  const { asks, tokens, small, big } = daily(s);
  if (!Number.isFinite(asks)) return html`<p>AMC cannot read the limits now. Ask an owner to check them.</p>`;
  const warning = priceWarning(common(s.house)?.dollarsPerDay, s.config?.budgets?.perAgent?.default, s.at);
  const exceptions = s.house.limits.ownNumbers ?? [];
  return html`<p class="y-about">For every agent without its own limits.</p>
    <p>An agent may ask an AI at most ${pill(s,"asks",asks)} ${asks === 1 ? "time" : "times"} a day.
    ${Number.isFinite(tokens) && html`Everything the AI reads and writes for it may add up to ${pill(s,"tokens",tokens)} tokens a day.`}
    It may make ${pill(s,"small",small)} small ${small === 1 ? "change" : "changes"} and ${pill(s,"big",big)} ${big === 1 ? "command or bigger change" : "commands and bigger changes"}.
    At the limit, AMC refuses the next one.</p>
    ${edit(s) && s.digest && offer(s)}
    ${warning && html`<p class="y-price">${warning}</p>`}
    ${(exceptions.length > 0 || edit(s)) && html`<p class="y-about">
      ${exceptions.map(id => html`<bdi>${id}</bdi> has its own limits. `)}
      <a class="link" href="./budgets">Limits for one agent</a></p>`}`;
}

function files(s) {
  if (!s.house?.files?.length) return html`<p>AMC cannot read the file list now.</p>`;
  return html`<div class="card list y-files">${s.house.files.map(({path, state, signWith}) => html`<div class="row">
    <code>${path}</code><span>${integrity(state)}${signWith && html`<br><code>${signWith}</code>`}</span>
    <button type="button" class="icon-btn" data-act="amc-copy" data-val="${path}" aria-label="Copy the path ${path}">${ico("copy")}</button></div>`)}</div>`;
}

function aiReview(list, editable) {
  const review = list?.waiting;
  if (!review) return "";
  const again = ["DENIED", "EXPIRED"].includes(review.status);
  const finish = editable && review.status === "QUORUM_MET";
  return html`<p dir="auto">${aiRequestText(review)}</p>
    ${!again && html`<a class="link" href="./approvals?agent=default&amp;approval=${encodeURIComponent(review.approvalRequestId)}">Read the request</a>`}
    ${finish && html`${aiPaper(markedPaper(list, review.ais))}
      ${btn("Use the new list", { act: "use-ais", val: review.approvalRequestId, go: true })}`}
    ${editable && again && btn("Ask again", { act: "ask-ais" })}`;
}

export function view(s) {
  const pending = waiting(s, "House rules");
  if (pending) return pending;
  const rows = limitRows(common(s.house));
  const policy = s.house?.approvals, canEdit = edit(s) && s.me.nativeCsrfToken;
  const editList = canEdit && s.allowedAis?.canChange;
  return html`${lead("House rules.", "AMC checks actions that pass through it.", "An agent can have its own numbers. AMC cannot stop an agent it only watches.")}
    ${s.readOnly && html`<p role="alert">${s.problem || locked}</p>`}
    ${canEdit && policy?.askTwoAgain?.length > 0 && ownYesQuestion(policy.askTwoAgain)}
    <div class="y-text" data-lamp>${numbers(s)}
    ${s.open !== "sets" && drawer(s)}
    ${s.message && html`<div class="y-said" data-result><p>${s.message}</p>
    ${s.undo && edit(s) && btn("Put it back", { act: "undo" })}</div>`}
    <p>${toolsText(s.house?.tools)} <a class="link" href="./ai-rules">See tools</a></p>
    <p>${destinations(s.house?.places, s.allowedAis?.state === "ready")} ${traffic(s.house?.filter)} AMC hides the keys and passwords it recognises. It can miss a name. <a class="link" href="./firewall">Traffic filter</a></p>
    <section class="block" id="allowed-ais"><h2>AIs that may be asked</h2>
      ${s.allowedAis?.ais?.length > 0 && html`<ul>${s.allowedAis.ais.map(row => html`<li dir="auto">${whereOf(row)}</li>`)}</ul>`}
      ${s.allowedAis?.practice && html`<p>AMC’s practice AI answers on this computer.</p>`}
      ${s.allowedAis?.deviceModel && html`<p>The built-in model may answer reviewed examples on this Mac.</p>`}
      <p>${aiStatus(s.allowedAis)}</p>
      ${editList && btn("Change", { act: "change-ais" })}
      ${aiReview(s.allowedAis, editList)}</section>
    <p>${lastSet(s.house?.ruleSet, s.house?.noRuleSet)} ${pill(s,"sets","See rule sets")}</p>
    ${s.open === "sets" && drawer(s)}</div>
    <div class="actions">${btn("See who decides what", { to: "./users", go: !(editList && s.allowedAis.waiting?.status === "QUORUM_MET") })}${btn("See all agents", { to: "./fleet" })}
    ${btn("Policy packs", { to: "./policypacks" })}</div>
    <section class="block"><h2>Who must say yes</h2>${approvals(policy, canEdit)}
      ${canEdit && policy?.state === "missing" && btn("Set up approval rules", { act: "setup" })}</section>
    ${smallChangesPart(s.small, canEdit)}
    ${kindsPart(s.house?.kinds, canEdit)}
    ${signaturesPart(s.house?.signatures, canEdit)}
    <section class="pro block">${rows.length > 0 && html`<h2>Every limit for one agent</h2>
    <div class="card">${table(["Limit","A day","A minute"],rows)}</div>`}<h2>Files</h2>${files(s)}</section>
    ${cmd("amc policy controls","Rules for actions, approvals and text checks.")}
    ${cmd("amc budgets status --agent <id>","What one agent used today, next to its limits.")}
    ${cmd("amc budgets sign","Sign the limits after checking them.")}${cmd("amc tools sign","Sign the tool list after checking it.")}
    ${cmd("amc fix-signatures","Sign the gateway file, the action rules, the tools and the agent lists again.")}
    ${cmd("amc residency status","Check where data may go.")}${cmd("amc residency init --file <yaml>","Write and sign the list of allowed places.")}`;
}
