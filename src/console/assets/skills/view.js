import { trustButton, trustStep } from "../folders/card.js";
import { html } from "../look/html.js";
import { ico } from "../look/icons.js";
import { btn, cmd, seg } from "../look/kit.js";
import { back, facts, lede } from "../look/parts/facts.js";
import { notice, unavailable } from "../mine/common.js";
import { accepted, addresses, among, editLink, findings, NOTHING_FOUND, heading, labels, ordered, restrictions, skillLink, titleOf, tone, topRows } from "./facts.js";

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

/** When a change counts, and a button that reads the folders anew. */
export const counted = ({ counts }, act) => counts && html`<section class="q-again"><p class="soft">${counts}</p><div class="actions">${btn("Read again", { act })}</div></section>`;

/** A switch that says what it closes. `off`: something else decides, and `help` says what. */
const toggle = (id, title, help, on, { val, off } = {}) => html`<div class="q-switch"><div><h2 id="${id}-title">${title}</h2><p id="${id}-help">${help}</p></div>
  <button type="button" class="s-sw" role="switch" id="${id}" data-act="q-only" ${val !== undefined && html`data-val="${val}"`} aria-checked="${String(on)}"
    aria-labelledby="${id}-title" aria-describedby="${id}-help"${off && html` disabled`}><i></i>${on ? "On" : "Off"}</button></div>`;

const where = "This works in chats that use the folder of this workspace, and in the terminal. In other chats you type the name.";
/** Who starts a skill: the AI by itself, or only the person. It stands here once there is a skill that works. */
function whoStarts({ byItself, skills, readOnly }) {
  if (!byItself || !skills.some(k => k.state === "ready")) return "";
  const { tool, onlyWhenAsked, told, leftOut } = byItself;
  if (tool === "unverified") return html`<section class="pane q-who"><h2>An AI starts a skill only when you type its name.</h2>
    <p>The signed list of tools does not verify, so AMC adds nothing to it. In a terminal, check it with this command.</p>${cmd("amc tools verify", null)}</section>`;
  if (tool === "missing") return html`<section class="pane q-who q-switch"><div><h2>An AI starts a skill only when you type its name.</h2>
    <p>It can also pick the one that fits by itself. ${where}</p></div>${!readOnly && btn("Let it pick", { act: "q-pick" })}</section>`;
  return html`<section class="pane q-who">${toggle("q-all", "Only when I ask", onlyWhenAsked ? "An AI starts a skill only when you type its name." : "An AI picks the skill that fits by itself. " + where, onlyWhenAsked, { off: readOnly })}
    ${!onlyWhenAsked && html`<p class="pro q-told">The AI hears of ${told} ${told === 1 ? "skill" : "skills"} at the start of a chat.${leftOut.length > 0 &&
      ` ${leftOut.length === 1 ? "This one is" : `These ${leftOut.length} are`} left out: ${leftOut.join(", ")}. To make room, open a skill and choose “Only when I ask for it”.`}</p>`}</section>`;
}

const ASKED = {
  file: "Its own file says so. To change it, change the file.",
  all: "An AI starts no skill by itself now. You can change that on the page Skills.",
  skill: "An AI starts it only when you type its name."
};
/** The same for one skill. One that only the AI can start has no such switch: then nobody could use it. */
function whoStartsThis({ paper: { skill: k, limits }, readOnly }) {
  if (k.state !== "ready" || limits.notInTheMenu) return "";
  return html`<section class="pane q-who">${toggle("q-this", "Only when I ask for it", ASKED[k.onlyWhenAsked] ?? "Where AIs pick skills by themselves, they may pick this one too.",
    !!k.onlyWhenAsked, { val: k.name, off: readOnly || ["file", "all"].includes(k.onlyWhenAsked) })}</section>`;
}

/** Where some wait: a box at each skill that an owner may accept from the list, and why not at the others. */
const tick = (k, ticked) => k.fitsTheList ? html`<label class="q-tick"><input type="checkbox" id="tick-${k.digest}" name="tick" data-tick="${k.digest}" data-name="${k.name}"${ticked.includes(k.digest) && html` checked`}>
  <span class="sr">Tick ${k.name}</span></label>` : html`<span class="q-tick soft">Open this one and read it.</span>`;
const row = (k, ticked) => html`<li${ticked && html` class="q-pickable"`}>${ticked && tick(k, ticked)}<a class="q-row ${k.state === "refused" && "soft"}" ${k.digest && html`href="${skillLink(k)}"`}>
  <strong>${titleOf(k.name)}<small>/${k.name}</small></strong><span class="q-what">${k.about}</span>
  <span class="q-meta"><span>${k.from}</span><span>${k.why}</span></span>
  <span class="chip ${tone(k)}">${labels[k.state]}</span>${k.digest && ico("open", 20)}</a></li>`;

const KINDS = [["all", "All"], ["waiting", "Waiting"], ["ready", "In use"], ["stopped", "Stopped"]];
export const ticks = n => btn(n ? `Read the ${n === 1 ? "one" : n} I ticked` : "Read the ones I ticked", { act: "q-many", go: n > 0, off: !n });
/** The list with its tools. A few skills need none. */
function rows(all, s) {
  const froms = [...new Set(all.map(k => k.from))].sort();
  return html`<section><h2 id="q-list" tabindex="-1">All of them</h2>
    ${all.length > 4 && html`<div class="q-tools"><label class="q-find">${ico("search", 20)}<span class="sr">Search your skills</span><input id="q-find" name="find" type="search" maxlength="200"
      placeholder="A name or a word" autocomplete="off" value="${s.find ?? ""}"></label>${seg("q-kind", s.kind ?? "all", KINDS, "Show")}
      ${froms.length > 1 && html`<label class="q-from"><span>From</span><select id="q-from" name="from"><option value="">everywhere</option>${froms.map(from =>
        html`<option value="${from}"${from === s.from && html` selected`}>${from}</option>`)}</select></label>`}</div>`}
    <div id="q-shown">${shown(s)}</div></section>`;
}
/** What the word and the filters leave. Drawn alone while somebody types. */
export function shown(s) {
  const list = among(ordered(s.skills), s), start = (s.group ?? 0) * perPage, ticked = !s.readOnly && ["all", "waiting"].includes(s.kind ?? "all") && list.some(k => k.fitsTheList) ? s.ticked ?? [] : null;
  if (!list.length) return html`<p class="q-none" role="status">No skill fits. Try another word, or show all.</p>`;
  return html`${ticked && html`<div class="q-many"><p>Tick the ones you want. AMC shows you their texts, and one password is enough.</p>
      ${list.filter(k => k.fitsTheList).length > 1 && btn("Tick all", { act: "q-all" })}<span id="q-ticks">${ticks(ticked.length)}</span></div>`}
    <ul class="q-rows">${list.slice(start, start + perPage).map(k => row(k, ["waiting", "changed"].includes(k.state) ? ticked : null))}</ul>
    ${list.length > perPage && html`<div class="actions">
      ${btn("Previous", { act: "q-group", val: (s.group ?? 0) - 1, off: !start })}
      <span role="status">Showing ${start + 1} to ${Math.min(start + perPage, list.length)} of ${list.length}</span>
      ${btn("Next", { act: "q-group", val: (s.group ?? 0) + 1, off: start + perPage >= list.length })}</div>`}
    ${cmd("amc skills list", "The same list in the terminal")}`;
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
      ${s.notes.map(trustStep).map(note => html`<p class="soft q-note">${note.words}</p>${note.asks && trustButton()}`)}</div>${box(list, s.readOnly)}</div>
    ${whoStarts(s)}
    ${list.length > 0 && rows(list, s)}${counted(s, "q-again")}
    <section class="q-more"><div><h2>More skills</h2><ul class="q-rows">
      ${!s.readOnly && html`<li><a class="q-way" href="${write}">${ico("edit")}<span><strong>Write one</strong>
        <small>Start from a good answer, or from nothing.</small></span>${ico("open")}</a></li>
      <li><a class="q-way" href="./skills?take=address">${ico("globe")}<span><strong>Get one from an address</strong>
        <small>From GitHub or another place that keeps skills.</small></span>${ico("open")}</a></li>
      <li><a class="q-way" href="./skills?take=folder">${ico("save")}<span><strong>Take one from a folder</strong>
        <small>One that lies on this computer, or that somebody sent you.</small></span>${ico("open")}</a></li>`}
      <li><a class="q-way" href="./bring">${ico("folder")}<span><strong>Bring some from another assistant</strong>
        <small>Each copy waits until you have read it.</small></span>${ico("open")}</a></li></ul></div>
      <p class="q-why">AMC has no public list of skills. Read the instructions and files before you accept one.<br><br>
      A skill of your own is a folder with a file SKILL.md. Put it into <code>~/.amc/skills</code> for all folders, or into <code>.amc/skills</code> for this one. AMC also reads the skills and commands of Claude Code and pi where they are.</p></section>`;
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
        <ol class="q-lines">${paper.text.replace(/\n$/, "").split("\n").map(t => html`<li><span>${t || " "}</span></li>`)}</ol>`}
      ${paper.files.slice(1).map((file, i) => fileView(file, i, paper.place))}
      <p class="q-sign" tabindex="-1"><span>End of the card</span><strong>${accepted(k, user, now)}</strong></p>
    </div></article></div>`;
}

function found(s) {
  const p = s.paper, k = p.skill;
  return html`<aside class="pane q-found"><h2>What AMC found</h2><ul class="q-seen">
    ${findings(p).map(item => html`<li>${item === NOTHING_FOUND ? html`<i></i>` : ico("alert", 20)}<span>${item}</span></li>`)}
    ${[...addresses(p.addresses), ...restrictions(p.limits)].map(item => html`<li><i></i><span>${item}</span></li>`)}
    </ul><p class="soft">AMC cannot see everything. Your reading counts.</p>
    ${facts([["From", k.from], ["State", labels[k.state]], ["Files", k.files]])}
    <div class="actions">${!s.readOnly && p.edit && k.state === "ready" && btn(p.edit.own ? "Change it" : "Make my own copy", { to: editLink(k), icon: "edit" })}
    ${!s.readOnly && p.cameFrom && k.digest && btn("Look for a newer version", { to: "./skills?newer=" + encodeURIComponent(k.name) })}
    ${k.digest && p.text != null && btn("Save it as a file", { act: "t-give", icon: "save" })}
    ${!s.readOnly && k.digest && k.from !== "AMC" && k.state !== "refused" && btn(k.state === "ready" ? "Take it out of use" : "Remove it", { act: "q-out" })}</div></aside>`;
}

export const use = k => k.start && html`<div class="q-do">
  ${btn("Copy " + k.start, { act: "amc-copy", val: k.start + " " })}
  ${btn("Open a chat", { to: "./chat?chat=new", go: true })}</div>`;

function decision(s) {
  const k = s.paper.skill;
  if (k.state === "ready") return html`<p class="q-tell">${k.start ? "Type " + k.start + (k.hint ? " " + k.hint : "") + " in a chat." : k.why}</p>${use(k)}`;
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
    ${whoStartsThis(s)}
    ${p.top?.length > 0 && html`<section class="pro"><h2>The lines at the top</h2>${facts(topRows(p.top))}</section>`}
    <section class="pro"><h2>The file itself</h2>${facts([["Place", p.place], ["Fingerprint", k.digest || "Unavailable"]])}
      ${cmd("amc skills review " + k.name, "The whole text and its fingerprint") }${cmd("amc skills list", "Every skill and its state")}</section>`;
}

export function password(decision, name, skipped = false) {
  const label = decision === "remove" ? "Remove it" : decision === "keep" ? "Keep and accept" : decision === "changed" ? "Save the new text" : decision === "copied" ? "Save my copy" : "Accept it";
  return html`<h2 tabindex="-1">${label}</h2><p${decision === "keep" && html` data-named`}>${name}</p>
    ${decision === "changed" && html`<p>AMC keeps the version before. To go back to it, take this one out of use, then open the older one under Stopped.</p>`}
    <p>${decision === "remove" ? "This takes the skill out of use. AMC keeps its files." :
      "This lets your AIs use these instructions. The decision covers this version across workspaces on this computer."}</p>
    ${skipped && html`<p>You did not open every file. Check them before deciding.</p>`}
    ${secret("q-confirm", decision, label)}`;
}
export const secret = (act, val, label) => html`<form data-act="${act}" data-val="${val}"><label class="field-in" for="q-word">Your password</label>
  <input id="q-word" name="password" type="password" autocomplete="current-password" required maxlength="1024">
  <div class="actions"><button type="submit" class="btn go">${label}</button>${btn("Not now", { act: "amc-shut" })}</div></form>`;

/** Before several are accepted at once: every text and file of them, then one password. */
/** The box carries exactly the versions that it shows, so a tick that changes behind it changes nothing. */
export const takeMany = papers => html`<h2 tabindex="-1">${papers.length === 1 ? "Read this skill" : `Read these ${papers.length} skills`}</h2>
  <p>AMC found nothing odd in these texts, but it cannot see everything.</p>
  <div class="q-texts">${papers.map(({ skill: k, files }) => html`<section><h3>${titleOf(k.name)} <small>${k.from}</small></h3>
    ${files.map(file => html`${files.length > 1 && html`<p>${file.path}</p>`}${file.found && html`<p>${file.found}</p>`}<pre tabindex="0" aria-label="${k.name}, ${file.path}">${file.text ?? "AMC cannot show this file."}</pre>`)}</section>`)}</div>
  <p>With your password your AIs may use ${papers.length === 1 ? "it" : "them"}. A skill that changes later waits again.</p>${secret("q-take", JSON.stringify(papers.map(({ skill: { name, digest } }) => ({ name, digest }))), papers.length === 1 ? "Use it" : `Use these ${papers.length}`)}`;

/** Before an AI may start skills by itself: all of them (`name` is empty), or this one. */
export function letItPick(name, adds) {
  return html`<h2 tabindex="-1">Let it pick</h2>
    <p>${name ? `An AI may then start ${name} by itself.` : "An AI may then start a skill by itself when it fits. It reads only skills that somebody here accepted."}</p>
    ${adds && html`<p>AMC adds one tool to the signed list: reading a skill that somebody here accepted. Chats that are open now and use this folder have to be started again, and open questions for a yes end.</p>`}
    ${!name && html`<p>You can take this back at any time, without a password.</p>`}
    ${secret("q-let", name, "Let it pick")}`;
}
