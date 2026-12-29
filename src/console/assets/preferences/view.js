import { html } from "../look/html.js";
import { search } from "../look/find.js";
import { ico, word } from "../look/icons.js";
import { btn, initials } from "../look/kit.js";
import { keepMyWork } from "../look/parts/account.js";
import { trustFirst } from "../look/parts/facts.js";
import { lead, waiting } from "../self/parts.js";
import { NEVER } from "./never.js";
import { firstView } from "./first.js";
import { over, overView } from "./over.js";
import { dataOf, linesOf, partsFor } from "./parts.js";
import { backButton, nameOf, row, rowsOf } from "./rows.js";
import { SUGGEST } from "./suggest.js";

const look = (theme, name) => html`<div class="y-look" data-theme="${theme}" aria-hidden="true">
  <div class="y-bartop"><i></i><i></i><i></i>${word(14)}
  <span>${["Home", "Chat", "Agents", "Approvals", "Evidence", "Connections"].map(x => html`<b>${x}</b>`)}</span>
  <em>${initials(name) || ico("person", 18)}</em></div><p><span>An agent does the work.</span>You decide what it may do.</p>
  <div class="y-row">${[-6,-5,-4,-3,-2,2,3,4,5,6,-1].map(i => html`<i class="${i > 0 ? "new" : i === -1 ? "on" : ""}" style="--i:${i};--n:${Math.abs(i)}"></i>`)}
  <div class="y-sheet"><p>Dear colleague,</p><p>The consent form is missing. Could you check the file?</p></div>
  <div class="y-ask"><strong>Save this letter?</strong><span>The agent asks you first.</span></div></div></div>`;

/** Dark or light is a picture of both. It stands in for the row of look.theme. */
function preview({ me, theme = "auto" }) {
  const name = me.thisComputer ? "" : me.username;
  return html`<div class="y-win" data-lamp="1.1" role="group" aria-label="Dark or light">${look("dark", name)}${look("light", name)}
    ${[["dark","Dark"],["light","Light"],["auto","Auto"]].map(([key, name]) => html`
    <button type="button" class="y-side" data-theme="${key}" data-act="amc-look" data-val="${key}" aria-pressed="${String(theme === key)}">
    <span>${ico("computer")}${ico("check")}${name}</span></button>`)}</div>
    <p class="y-now"><span>Always dark.</span><span>Always light.</span><span>Dark or light, like your computer.</span></p>`;
}

/** The groups that have something in them for this person. */
const groupsOf = (s) => {
  const used = new Set([...rowsOf(s), ...partsFor(s)].map(({ group }) => group));
  return s.view.groups.filter(({ id }) => used.has(id));
};
/** The address names a group, or one thing in it: a setting, or a part such as "devices". */
export function placeAt(s, hash) {
  const asked = hash.slice(1), groups = groupsOf(s), group = groups.find(({ id }) => id === asked);
  const one = group ? undefined : [...rowsOf(s), ...partsFor(s)].find(({ id }) => id === asked);
  return { part: one?.group ?? group?.id ?? groups[0].id, one: one?.id ?? "", first: asked === "start" };
}

const list = (rows) => rows.length > 0 && html`<ul class="s-rows">${rows.map((one) => row(one))}</ul>`;
/** `id`: the part whose lines these are. Its first line is where the address leads. */
const lines = (all, id) => all.length > 0 && html`<ul class="y-lines">${all.map(({ title, text, control, result, pro }, at) =>
  html`<li${pro && html` class="pro"`}${id && at === 0 && html` id="${nameOf(id)}-row" tabindex="-1"`}><h3>${title}</h3>${result ? html`<p data-result>${trustFirst(result)}</p>` : html`<p>${text}</p>`}${control}</li>`)}</ul>`;

/* What the search reads: the name, the help, the choices, and what other programs call it. */
const rowWords = (one) => ({ ...one, name: one.title, text: one.help, words: `${one.find ?? ""} ${one.id.replaceAll(/[.-]/g, " ")} ${one.control.kind === "choice" ? Object.values(one.control.values).join(" ") : ""}` });
const lineWords = (line, group) => ({ ...line, group, line: true, name: line.title, words: line.find });

/** What the page shows now, so that preferences.js reads only the parts that are on the screen. */
export function shown(s) {
  // What an owner suggests has a line of its own in "Sets and moving".
  const rows = rowsOf(s).filter(({ id }) => id !== SUGGEST), parts = partsFor(s), typed = (s.typed ?? "").trim();
  // Who looks for a setting or changed it sees it, also when Simple leaves it out of its group.
  const whole = (hits) => hits.map((one) => ({ ...one, pro: false }));
  if (typed) {
    const hits = whole(search(typed, [...rows.map(rowWords), ...parts.flatMap((part) => linesOf(s, part).map((line) => lineWords(line, part.group)))], 40));
    const never = search(typed, NEVER.map((line) => lineWords(line, "")), 4);
    return { typed, hits, never, parts: parts.filter(({ group }) => hits.some((one) => one.line && one.group === group)) };
  }
  if (s.mine) return { mine: true, hits: whole(rows.filter(({ from }) => from === "you")), never: [], parts: [] };
  return { hits: rows.filter(({ group }) => group === s.at.part), never: [], parts: parts.filter(({ group }) => group === s.at.part) };
}

/** The last change of the account, also after the note about it is gone. */
function undoLast(s) {
  const titles = Object.keys(s.view.before).map((id) => s.view.settings.find((one) => one.id === id)?.title);
  return html`<div class="s-last"><p>Your last change: ${titles.length > 3 ? `${titles.length} settings` : titles.join(", ")}.</p>${btn("Undo it", { act: "set-undo-last" })}</div>`;
}

/** What a person looked for, or what they changed: under the name of each group, the best hit first. */
function found(s, { typed, mine, hits, never }) {
  const names = new Map(s.view.groups.map(({ id, title }) => [id, title]));
  const groups = [...new Set(hits.map(({ group }) => group))].map((group) => {
    const own = hits.filter((one) => one.group === group);
    return html`<h2>${names.get(group)}</h2>${list(own.filter(({ line }) => !line))}${lines(own.filter(({ line }) => line))}`;
  });
  const count = hits.length + never.length;
  return html`<p class="sr" role="status">${mine ? `${count} changed` : `${count} found`}</p>
    ${count === 0 && html`<p class="s-none">${typed ? `No setting has the words “${typed}”. Try one word, such as “text”, “thinking” or “sound”.` : "You changed nothing yet. AMC works with what it came with."}</p>`}
    ${groups}${never.length > 0 && html`<h2>What AMC does not have</h2>${lines(never)}`}${mine && html`${s.view.before && undoLast(s)}${backButton(count)}`}`;
}

/** Why the values of the workspace cannot be changed, once for the whole group. */
function shared(s, rows) {
  const own = rows.filter(({ file }) => file);
  if (own.length === 0) return false;
  const problems = new Set(own.map(({ problem }) => problem).filter(Boolean));
  return html`${[...problems].map((problem) => html`<p class="s-problem">${problem}</p>`)}
    ${!s.me.roles?.includes("OWNER") && html`<p class="s-hidden">Only an owner can change what counts for everybody here.</p>`}`;
}

/** The right side: what was looked for, what the person changed, or one group. */
export function partView(s) {
  const now = shown(s);
  if (now.typed || now.mine) return found(s, now);
  const { part } = s.at, group = s.view.groups.find(({ id }) => id === part);
  const hidden = [...now.hits, ...now.parts.flatMap((one) => linesOf(s, one))].filter((one) => one.pro).length;
  const drawn = (one) => html`${lines(linesOf(s, one), one.id)}${one.more?.(dataOf(s, one), s)}`;
  return html`<h2 id="set-head" tabindex="-1">${group.title}</h2><p class="s-about">${group.about}</p>
    ${part === "look" && preview(s)}${now.parts.filter(({ first }) => first).map(drawn)}${list(now.hits.filter(({ id }) => id !== "look.theme"))}${shared(s, now.hits)}
    ${hidden > 0 && html`<p class="simple-only s-hidden">${hidden === 1 ? "One more setting is" : `${hidden} more settings are`} shown with Pro. ${btn("Show Pro", { act: "amc-detail", val: "pro", quiet: true })}</p>`}
    ${now.parts.filter(({ first }) => !first).map(drawn)}`;
}

export function view(s) {
  const pending = waiting(s, "Settings");
  if (pending) return pending;
  if (s.at.first) return firstView(s, preview(s));
  const changed = rowsOf(s).filter(({ from }) => from === "you").length;
  return html`${lead("Settings.", "Make AMC yours.")}
    ${s.view.problem && html`<p class="s-problem" role="alert">${s.view.problem} ${btn("Put everything back", { act: "set-all-back" })}</p>`}
    ${s.kept === null && html`<p class="s-problem" role="alert">AMC cannot read the settings of the workspace now. Your own settings are here.</p>`}
    <div class="s-tools"><label class="s-find">${ico("search", 22)}<input id="set-find" name="find" type="search" autocomplete="off" spellcheck="false" aria-label="Look for a setting"
        aria-controls="set-part" placeholder="Look for a setting, for example thinking" value="${s.typed ?? ""}"></label>
      <button type="button" class="pill" data-act="set-mine" aria-pressed="${String(Boolean(s.mine))}">What I changed <b>${changed}</b></button></div>
    ${overView(s.me.thisComputer ? null : dataOf(s, over), lines)}
    <div class="s-cols"><nav class="s-parts" aria-label="Parts of the settings">${groupsOf(s).map(({ id, title }) =>
      html`<a href="#${id}"${id === s.at.part && !s.mine && !s.typed && html` aria-current="true"`}>${title}</a>`)}</nav>
      <section id="set-part" class="s-part">${partView(s)}</section></div>
    <p class="s-where">${s.view.keeps ? "Your account keeps your settings." : !s.view.problem && "This browser keeps your settings until you have an account."}
      ${s.me.thisComputer && keepMyWork(s.me)}</p>`;
}
