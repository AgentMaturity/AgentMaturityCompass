import { html } from "../look/html.js";
import { ico } from "../look/icons.js";
import { btn, cmd } from "../look/kit.js";
import { back, facts, lede } from "../look/parts/facts.js";
import { notice, unavailable } from "../mine/common.js";
import { accepted, addresses, findings, heading, labels, ordered, restrictions, skillLink, titleOf, tone } from "./facts.js";

const write = "./skills?new=1";
const perPage = 50;
function box(all, readOnly) {
  const cards = all.filter(k => k.digest).slice(0, 6), n = cards.length;
  return html`<div class="q-box" style="--n:${Math.max(n, 4)};--seen:${n}">
    <i class="q-lamp" data-lamp="1.1"></i><i class="q-shade"></i><i class="q-floor"></i><i class="q-wall q-back"></i><i class="q-wall q-left"></i>
    ${cards.map((k, i) => html`<a class="q-card ${tone(k)}" href="${skillLink(k)}" data-skill="${k.name}"
      style="--i:${i}" aria-label="${k.name}. ${labels[k.state]}. ${k.from}">
      <span class="q-tab"><span>${titleOf(k.name)}</span></span>
      <span class="q-sheet">${i === 0 && html`<b>${k.about || k.why}</b>`}</span></a>`)}
    ${!readOnly && html`<a class="q-card q-later ${!n && "q-first"}" href="${write}" style="--i:${n || 1.4}">
      <span class="q-tab">${n ? "Write one" : "Your first skill"}</span><span class="q-sheet">
      ${!n && html`<b>It comes from a good answer.</b><b>Start with a chat or write one.</b>`}</span></a>`}
    <i class="q-wall q-right"></i><i class="q-rim q-rim-r"></i><span class="q-wall q-front" aria-hidden="true">Skills</span><i class="q-rim q-rim-f"></i>
  </div>`;
}

const row = k => html`<li><a class="q-row ${k.state === "refused" && "soft"}" ${k.digest && html`href="${skillLink(k)}"`}>
  <strong>${titleOf(k.name)}<small>/${k.name}</small></strong><span class="q-what">${k.about}</span>
  <span class="q-meta"><span>${k.from}</span><span>${k.why}</span></span>
  <span class="chip ${tone(k)}">${labels[k.state]}</span>${k.digest && ico("open", 20)}</a></li>`;

function rows(list, group = 0) {
  const start = group * perPage;
  return html`<section><h2 id="q-list" tabindex="-1">All of them</h2>
    <ul class="q-rows">${list.slice(start, start + perPage).map(row)}</ul>
    ${list.length > perPage && html`<div class="actions">
      ${btn("Previous", { act: "q-group", val: group - 1, off: !group })}
      <span role="status">Showing ${start + 1} to ${Math.min(start + perPage, list.length)} of ${list.length}</span>
      ${btn("Next", { act: "q-group", val: group + 1, off: start + perPage >= list.length })}</div>`}
    ${cmd("amc skills list", "The same list in the terminal")}</section>`;
}

export function listView(s) {
  const fallback = unavailable(s, "Skills");
  if (fallback) return fallback;
  const list = ordered(s.skills), { title, next, action } = heading(list);
  return html`${notice(s)}<div class="q-hall"><div class="q-say">
    ${lede(title, next, "A skill is a short instruction. Any of your AIs can follow it.")}
    <div class="actions">
      ${action !== "Open a chat" && !list[0]?.digest ? btn("See why", { go: true, act: "q-group", val: 0 }) :
        btn(action, { go: true, to: action === "Open a chat" ? "./chat" : skillLink(list[0]) })}
      ${!s.readOnly && btn("Write one", { to: write })}</div>
      ${s.notes.map(note => html`<p class="soft q-note">${note}</p>`)}</div>${box(list, s.readOnly)}</div>
    ${list.length > 0 && rows(list, s.group)}
    <section class="q-more"><div><h2>More skills</h2><ul class="q-rows">
      ${!s.readOnly && html`<li><a class="q-way" href="${write}">${ico("edit")}<span><strong>Write one</strong>
        <small>Start from a good answer, or from nothing.</small></span>${ico("open")}</a></li>`}
      <li><a class="q-way" href="./bring">${ico("folder")}<span><strong>Bring some from another assistant</strong>
        <small>Each copy waits until you have read it.</small></span>${ico("open")}</a></li></ul></div>
      <p class="q-why">AMC has no public list of skills. Read the instructions and files before you accept one.</p></section>`;
}

function fileView(file, i, place) {
  return html`<details class="q-prog" id="q-file-${i}"><summary>${ico("file")}<span><strong>${file.path}</strong>
    <small>${file.bytes} bytes · ${file.kind}</small></span><b><span>Show it</span><span>Close it</span>${ico("down")}</b></summary>
    ${file.found && html`<p>${file.found}</p>`}
    ${file.text == null ? html`<p>AMC cannot show this file. Look at it yourself in ${place}.</p>` :
      html`<pre tabindex="0" aria-label="${file.path}"><code>${file.text.split("\n").map(t => html`<i>${t || " "}</i>`)}</code></pre>`}
  </details>`;
}

function sheet({ paper, user, now }) {
  const k = paper.skill;
  return html`<div class="q-pile"><article class="q-big ${tone(k)}"><h2 class="q-tab">${k.name}</h2>
    <div class="paper q-paper">${k.about && html`<p class="q-lead">${k.about}</p>`}
      ${paper.text == null ? html`<p>${k.why}</p><p>${paper.place}</p>` : html`
        <ol class="q-lines">${paper.text.split("\n").map(t => html`<li><span>${t || " "}</span></li>`)}</ol>`}
      ${paper.files.slice(1).map((file, i) => fileView(file, i, paper.place))}
      <p class="q-sign" tabindex="-1"><span>End of the card</span><strong>${accepted(k, user, now)}</strong></p>
    </div></article></div>`;
}

function found(s) {
  const p = s.paper, k = p.skill;
  return html`<aside class="pane q-found"><h2>What AMC found</h2><ul class="q-seen">
    ${findings(p).map(item => html`<li>${ico("alert", 20)}<span>${item}</span></li>`)}
    ${[...addresses(p.addresses), ...restrictions(p.limits)].map(item => html`<li><i></i><span>${item}</span></li>`)}
    </ul><p class="soft">AMC cannot see everything. Your reading counts.</p>
    ${facts([["From", k.from], ["State", labels[k.state]], ["Files", k.files]])}
    ${!s.readOnly && k.digest && k.state !== "refused" && btn(k.state === "ready" ? "Take it out of use" : "Remove it", { act: "q-out" })}</aside>`;
}

export const use = k => k.start && html`<div class="q-do">
  ${btn("Copy " + k.start, { act: "amc-copy", val: k.start + " " })}
  ${btn("Open a chat", { to: "./chat?chat=new", go: true })}</div>`;

function decision(s) {
  const k = s.paper.skill;
  if (k.state === "ready") return html`<p class="q-tell">${k.start ? "Type " + k.start + " in a chat." : k.why}</p>${use(k)}`;
  if (s.readOnly || !k.digest || s.paper.text == null) return btn("See the box", { to: "./skills", go: true });
  const changed = k.state === "changed", refused = k.state === "refused";
  return html`<div class="q-tell"><strong>Read to the end first.</strong><span>One decision covers this version across workspaces on this computer.</span></div>
    <div class="q-do">${btn(changed ? "Accept the new text" : refused ? "Put it back" : "I have read it. My AIs may use it", { act: "q-yes", go: true })}
    ${changed && btn("Keep it stopped", { act: "q-stay" })}</div>`;
}

export function paperView(s) {
  const fallback = unavailable(s, "Skills");
  if (fallback) return fallback;
  const p = s.paper, k = p.skill;
  return html`${back("./skills", "Skills")}${notice(s)}
    ${lede(titleOf(k.name) + ".", k.state === "waiting" ? "Read it, then accept it." : labels[k.state] + ".", k.why)}
    <div class="q-stage q-one"><i class="q-sun" data-lamp="1.2"></i>
      <div class="q-desk">${sheet(s)}${found(s)}</div><i class="q-rear"></i>
      <section class="q-fixed" aria-label="Your decision">${decision(s)}</section></div>
    <section class="pro"><h2>The file itself</h2>${facts([["Place", p.place], ["Fingerprint", k.digest || "Unavailable"]])}
      ${cmd("amc skills review " + k.name, "The whole text and its fingerprint") }${cmd("amc skills list", "Every skill and its state")}</section>`;
}

export function password(decision, name, skipped = false) {
  const label = decision === "remove" ? "Remove it" : decision === "keep" ? "Keep and accept" : "Accept it";
  return html`<h2 tabindex="-1">${label}</h2><p>${name}</p>
    <p>${decision === "remove" ? "This takes the skill out of use. AMC keeps its files." :
      "This lets your AIs use these instructions. The decision covers this version across workspaces on this computer."}</p>
    ${skipped && html`<p>You did not open every file. Check them before deciding.</p>`}
    <form data-act="q-confirm" data-val="${decision}"><label class="field-in" for="q-word">Your password</label>
      <input id="q-word" name="password" type="password" autocomplete="current-password" required maxlength="1024">
      <div class="actions"><button type="submit" class="btn go">${label}</button>${btn("Not now", { act: "amc-shut" })}</div>
    </form>`;
}
