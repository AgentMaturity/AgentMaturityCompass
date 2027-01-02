import { when } from "../connections/facts.js";
import { html } from "../look/html.js";
import { ico } from "../look/icons.js";
import { btn, cmd } from "../look/kit.js";
import { facts, lede } from "../look/parts/facts.js";
import { notice, unavailable } from "./common.js";
import { choices, isOld, jobs, kinds, noteHeading, origin, ownCount, questions, recipients, usedKinds } from "./facts.js";

const press = (label, act, val, quiet = false) => btn(label, { act, val, quiet });
const named = (label, what, act, value) => html`<button type="button" class="btn" data-act="${act}"
  data-val="${value}" aria-label="${label}: ${what}">${label}</button>`;

function editor(s, line) {
  const id = line?.id ?? "new", kind = s.kind ?? "work";
  return html`<form class="v-edit" data-act="v-keep" data-val="${id}">
    ${s.note.allowed ? html`<label class="sr" for="v-in-${id}">${line ? "Change this line" : "Write one more line"}</label>
      <textarea class="v-in" rows="2" name="words" id="v-in-${id}" required>${s.draft ?? line?.text}</textarea>
      <p class="v-count tiny" role="status"></p>
      ${!line && html`<div class="v-about" role="group" aria-label="What it is about"><span>It is about</span>
        ${Object.entries(kinds).slice(0, 4).map(([k, title]) => html`<button type="button" class="pill"
          data-act="v-kind" data-val="${k}" aria-pressed="${String(kind === k)}">${title}</button>`)}</div>`}
      <p class="tiny">Leave out health, faith, and details of other people.</p>` :
      html`<p>${line.text}</p><p>A line that you delete here cannot come back.</p>`}
    <div class="v-do">${s.note.allowed && html`<button class="btn" type="submit">Keep it</button>`}
      ${line && html`${(line.on || s.note.allowed) && press(line.on ? "Switch it off" : "Switch it on", "v-switch", id, true)}
        ${press("Delete it", "v-delete", id, true)}`}${press("Close", "v-close", "", true)}</div></form>`;
}

function row(s, line) {
  const [from, at] = origin(line, s.now), open = s.edit === line.id && !s.readOnly;
  return html`<li class="v-line ${line.on ? "" : "off"}" data-line="${line.id}">
    ${open ? editor(s, line) : html`<p class="v-text">${line.on ? line.text : html`<s>${line.text}</s>`}</p>`}
    <p class="v-from"><b class="pro">${line.number}</b>${!line.on && html`<strong>Off. </strong>`}${from}<span>${at}</span></p>
    ${!open && !s.readOnly && isOld(line, s.now) && html`<div class="v-do v-still"><span>Still true?</span>${named("Yes", line.text, "v-true", line.id)}
      ${s.note.allowed && named("Change", line.text, "v-open", line.id)}${named("Forget", line.text, "v-delete", line.id)}</div>`}
    ${!open && !s.readOnly && html`<button type="button" class="v-pen" data-act="v-open" data-val="${line.id}"
      aria-label="${s.note.allowed ? "Change" : "Switch off or delete"}: ${line.text}">${ico("edit", 18)}</button>`}</li>`;
}

function question(kind) {
  const [title, ...answers] = questions[kind];
  return html`<li class="v-line v-ask"><p class="v-from">No answer yet</p><p class="v-text">${title}</p>
    <form class="v-do v-name" data-act="v-name">
      ${kind === "name" ? html`<input id="v-name" type="text" name="first" aria-label="${title}" autocomplete="given-name" placeholder="First name" required>
        <button type="submit" class="btn">Use this name</button>` :
      answers.map(([label], index) => press(label, "v-say", kind + ":" + (index + 1)))}
      ${named("Skip", title, "v-skip", kind)}</form></li>`;
}

function work(s) {
  const list = choices(s.note, s.options);
  const model = a => a ? a.provider + " · " + a.model : "Usual order";
  return html`<details id="v-choices"><summary>Choose an AI for each job</summary>
    ${Object.entries(jobs).map(([key, label]) => html`<form class="v-do" data-act="v-job" data-val="${key}">
      ${s.readOnly ? html`<span>${label}</span>${model(s.note.work[key] ?? s.note.order[0])}` : html`
        <label for="v-job-${key}">${label}</label>
        <select id="v-job-${key}" name="choice"><option value="">Usual order · ${model(s.note.order[0])}</option>
        ${list.map((a, index) => html`<option value="${index}" ${model(a) === model(s.note.work[key]) && html`selected`}>${model(a)}</option>`)}</select>
        <button class="btn" type="submit">Keep choice</button>`}</form>`)}
    ${btn("Put your AIs in order", { to: "./integrations?view=ais" })}</details>`;
}

/** One text of the person's own. A switched off text stays, and where nothing new may be kept it can still go away. */
function always(s, write) {
  const { always: own, limits } = s.note;
  if (!own && !write) return "";
  const typed = s.own ?? own?.text ?? "";
  return html`<section class="v-kind v-mine"><h3>What every AI should know</h3><form data-act="v-own">
    ${write ? html`<label class="sr" for="v-own-words">What every AI should know</label>
      <textarea class="v-in" rows="4" name="words" id="v-own-words" aria-describedby="v-own-about v-own-count"
        placeholder="For example: I write for customers in Spain. Use metric units.">${typed}</textarea>
      <p class="v-count tiny" id="v-own-count">${ownCount(typed, limits)}</p>` : html`<pre class="v-exact">${own.text}</pre>`}
    <p class="tiny" id="v-own-about">${s.here ? "It counts in every folder where you have no account." : s.everywhere ? "It counts in every folder on this computer." : "It counts for your account in this folder."} It goes along when a chat begins and after you change it.</p>
    ${!s.readOnly && html`<div class="v-do">${write && html`<button class="btn" type="submit">Save</button>`}
      ${own && html`<button type="button" role="switch" class="v-sw" aria-checked="${String(own.on)}" aria-label="Your text goes along"
        data-act="v-own-on"><i></i><span>${own.on ? "On" : "Off"}</span></button>${press("Delete the text", "v-own-gone", "", true)}`}</div>`}</form></section>`;
}

/** The way of answering that the person writes. It is closed until they want it, because most people need none. */
function ownWay(s, write) {
  const { way, limits } = s.note, typed = s.way ?? (write && way);
  if (!way && !write) return "";
  return html`<section class="v-kind v-mine" id="v-way"><h3>My own way of answering</h3>${!typed ? html`
    ${way && html`<pre class="v-exact">${way.text}</pre>`}
    <p class="tiny">Say how an AI should answer, give it a name, and choose it in a chat like “Short” or “Formal”.</p>
    <div class="v-do">${write ? press("Write it", "v-way-new") : !s.readOnly && press("Delete it", "v-way-gone", "", true)}</div>` : html`<form data-act="v-way">
    <p class="v-do"><label for="v-way-name">Name</label><input id="v-way-name" class="v-in" type="text" name="first" maxlength="${limits.wayNameCharacters}" value="${typed.name}" placeholder="For example: Dry" required></p>
    <div class="v-about" role="group" aria-label="Start from a ready way"><span>Start from</span>${s.ready === undefined ? "One moment." : s.ready.map(([title], index) =>
      html`<button type="button" class="pill" data-act="v-way-from" data-val="${index}">${title}</button>`)}</div>
    <label class="sr" for="v-way-words">How an AI should answer</label>
    <textarea class="v-in" rows="4" name="words" id="v-way-words" required aria-describedby="v-way-about v-way-count"
      placeholder="For example: Give facts only. No small talk. End with one question.">${typed.text}</textarea>
    <p class="v-count tiny" id="v-way-count">${ownCount(typed.text, limits, limits.wayCharacters)}</p>
    <p class="tiny" id="v-way-about">It goes along only in chats where you chose it, under “Tune”. AIs that may not read this page answer in the normal way.</p>
    <div class="v-do"><button class="btn" type="submit">Save</button>${way ? html`${btn("Use it for all new chats", { to: "./settings#told", quiet: true })}
      ${press("Delete it", "v-way-gone", "", true)}` : press("Close", "v-way-close", "", true)}</div></form>`}</section>`;
}

function front(s) {
  const { note } = s, write = note.allowed && !s.readOnly;
  return html`<h2>To every AI I ask</h2><p class="v-to">${note.goesAlong && note.allowed && note.on
    ? "Only AIs you allow may read this." : "Nothing here goes along with your questions."}</p>
    ${always(s, write)}${ownWay(s, write)}
    ${Object.entries(kinds).map(([kind, title]) => {
      const lines = note.lines.filter(l => l.kind === kind);
      const ask = write && s.first && questions[kind] && !s.skips?.includes(kind) && !lines.length;
      if (!lines.length && !ask && kind !== "tools") return "";
      return html`<section class="v-kind"><h3>${title}${kind === "tools" && html` <small>Only AMC reads this</small>`}</h3>
        <ul>${lines.map(l => row(s, l))}${ask && question(kind)}</ul>${kind === "tools" && work(s)}</section>`;
    })}
    ${s.gone && write && html`<div class="v-line gone">Forgotten. ${named("Put it back", s.gone.text, "v-undo", "")}</div>`}
    ${write && (s.edit === "new" ? html`<div class="v-more open">${editor(s)}</div>` :
      html`<button type="button" class="v-more" data-act="v-open" data-val="new">${ico("plus")}
        <span>${note.lines.length ? "Write one more line" : "Write the first line"}</span></button>`)}
    <p class="v-wish">A line is a wish. It never allows an agent anything.</p>`;
}

function edge({ note, readOnly }) {
  if (!note.allowed) return html`<aside class="v-edge"><div class="v-slip glass">Off in this workspace</div></aside>`;
  if (!note.on) return html`<div class="v-cover pane"><strong>Paused</strong><p>AMC adds no lines and notices nothing.</p></div>`;
  return html`<aside class="v-edge"><h2>Noticed, not used yet</h2><ul>
    ${note.noticed.length ? note.noticed.map(x => html`<li class="v-slip glass"><p class="v-slip-t">${x.text}</p>
      <p class="small soft">${x.because}</p>${!readOnly && x.ask != null && html`<div class="v-do">
        ${named("Use it", x.text, "v-yes", x.ask)}${named("Forget it", x.text, "v-no", x.ask)}</div>`}</li>`)
      : html`<li class="v-ghost">Nothing waits.</li>`}</ul>
    ${!readOnly && html`<button type="button" role="switch" class="v-sw" aria-checked="${String(note.notice)}" data-act="v-notice"><i></i><span>Notice what I press often</span></button>`}
    <p class="v-how">${note.notice ? "AMC only counts buttons that you press. It reads no message for this." : "AMC counts nothing now. What it counted before stays."}</p></aside>`;
}

function head(s, firms, text) {
  const { note, back } = s, paused = !note.on && note.allowed && !back && !s.readOnly;
  return html`<div class="v-say">${lede(...noteHeading(note, back, text))}
    ${note.reason && html`<p class="sub">${note.reason}</p>`}
    ${back && firms?.length > 0 && html`<div class="v-as"><p>Look at the copy for</p><div class="pills">
      ${firms.map(c => html`<button type="button" class="pill" data-act="v-as" data-val="${c.name}"
        aria-pressed="${String(c.name === s.as)}">${c.name}</button>`)}</div></div>`}
    <div class="actions">${note.damaged ? !s.readOnly && press("Delete everything", "v-wipe") : html`
      ${btn(back ? "Turn it back" : "See it as an AI gets it", { act: "v-turn", go: !paused, icon: back ? "back" : "eye" })}
      ${!back && note.allowed && !s.readOnly && btn(note.on ? "Pause" : "End the pause", { act: "v-pause", go: paused })}`}</div>
    <div class="v-pro pro">${facts([
      ["On the paper", `${note.lines.length} of ${note.limits.lines} lines`],
      ["Your text", note.always ? `${ownCount(note.always.text, note.limits)}${note.always.on ? "" : ", off"}` : "None"],
      ["Your own way", note.way ? ownCount(note.way.text, note.limits, note.limits.wayCharacters) : "None"],
      ["Lines that go along", text ? `${note.goesAlong.lines} ${note.goesAlong.lines === 1 ? "line" : "lines"}, ${note.goesAlong.characters} of ${note.limits.onCharacters.toLocaleString("en")} characters` : "Nothing"],
      ["File", `state/about-you/${s.here || s.everywhere ? "this-computer" : "<account number>"}.json in the AMC folder. The file is unsigned and unencrypted.`],
      ["Kept", "The signed record of the chat includes the words sent after your question."]])}
      <p>${s.here ? "The terminal shows the same lines. With an account you take them along, and it then has its own." : s.everywhere ? "The terminal and your other folders on this computer show the same lines." : "In the terminal, lines belong to the account with the name of your computer account."}</p>
      ${cmd("amc me", "Read your lines")}</div></div>`;
}

function envelope(c, s) {
  const can = c.gets && s.note.on && s.note.allowed && s.note.goesAlong && c.connected;
  return html`<li class="v-post ${can ? "on" : ""} ${c.local ? "v-own" : ""}">
    <div class="v-mail"><span class="v-lid"></span><span class="v-copy"></span><div class="v-front">
      <svg class="v-vee" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true"><path d="M0 0 50 100 100 0" vector-effect="non-scaling-stroke"/></svg>
      <h3>${c.name}</h3>${!c.local && !s.readOnly && html`<button type="button" role="switch" class="v-sw"
        aria-checked="${String(!c.off)}" aria-label="${c.name} may read it" data-act="v-co" data-val="${c.name}">
        <i></i><span>${c.off ? "Off" : "On"}</span></button>`}</div></div>
    <p class="small soft">${!c.gets ? "Gets no lines." : !c.connected ? "Not connected." : can ? "May read it." : "No lines go along now."}</p></li>`;
}

function below(s, firms) {
  return html`<section class="block v-part"><div><h2>Who may read it</h2>
    <p>These switches apply at each company’s usual address. With any company off, OpenRouter and addresses AMC cannot identify get no lines.</p>
    <p>Your agents never get them. A person who runs AMC could open the file behind this page.</p></div>
    <ul class="v-posts">${firms === undefined ? html`<li role="status">Checking your AIs…</li>` : firms === null ? html`<li>AMC could not check your AIs. Open this page again.</li>` :
      firms.map(c => envelope(c, s))}<li class="v-post v-next">${btn("Connect an AI", { to: "./connect?what=ai" })}</li></ul></section>
    <section class="block v-part"><div><h2>Where it was used</h2>
      <p>Old chats keep the words they were given. Continuing a chat can send them again. Start a new chat to leave them behind.</p></div>
      ${s.recent?.length ? html`<ul class="glass v-rows">${s.recent.map(c => html`<li><a class="v-chat" href="./chat?chat=${encodeURIComponent(c.chat)}">
        <i class="v-mini"></i><span>Open chat<small>${usedKinds(c.kinds)}</small></span><time>${when(c.at, s.now)}</time>${ico("open")}</a></li>`)}
        <li>${btn("See all your chats", { to: "./chat", quiet: true })}</li></ul>` :
        html`<div class="v-none"><p>${s.recent === null ? "AMC could not check your chats." : s.recent ? "No answer has used them yet." : "Checking your chats…"}</p>
          ${btn("See all your chats", { to: "./chat", quiet: true })}</div>`}</section>
    ${!s.readOnly && html`<section class="block v-part v-end"><h2>Start with an empty sheet</h2><div>
      <p>AMC deletes your lines, your text, your way of answering, what it noticed and your AI choices. Companies you switched off stay off.</p>
      ${press("Delete everything", "v-wipe")}</div></section>`}`;
}

export function view(s) {
  const fallback = unavailable(s, "About you");
  if (fallback) return fallback;
  const { note, back } = s, firms = recipients(note, s.options);
  const text = note.allowed && note.on && !note.damaged && (!s.as || firms?.find(c => c.name === s.as)?.gets) && note.goesAlong?.text;
  return html`${notice(s)}<div class="v-desk">${head(s, firms, text)}
    <div class="v-letter"><span class="v-lamp" data-lamp="1.2"></span><div class="v-page"
      ${!note.on && note.allowed && !back && !note.damaged && html`inert`}><span class="v-under"></span>
      <div class="paper v-sheet">${note.damaged ? html`<div class="v-blank">AMC cannot read this. It uses nothing from the file.</div>` :
        html`${!back ? front(s) : text ? html`<h2>The exact words</h2><p class="v-then">First comes your question</p>
          <pre class="v-exact">${text}</pre>${press("Copy the words", "v-copy")}` : html`<h2>Nothing goes along now.</h2>`}
        <button type="button" class="v-corner" data-act="v-turn" aria-label="Turn the letter over">
          <svg viewBox="0 0 84 84" aria-hidden="true"><path d="M84 0C62 2 26 3 13 8 6 11 4 18 3 28 2 44 1 64 0 84Z" fill="var(--sunk)"/></svg>
          ${ico(back ? "back" : "eye", 20)}</button>`}</div></div>${!back && !note.damaged && edge(s)}</div></div>
    ${!back && !note.damaged && below(s, firms)}`;
}
