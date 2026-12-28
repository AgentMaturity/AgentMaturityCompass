import { html } from "../look/html.js";
import { ico } from "../look/icons.js";
import { count } from "../connections/facts.js";
import { trustButton, trustStep } from "../folders/card.js";
import { btn, cmd } from "../look/kit.js";
import { facts, lede, link } from "../look/parts/facts.js";
import { notice, unavailable } from "../mine/common.js";
import { counted, secret } from "../skills/view.js";
import { EXAMPLE, MINE, heading, noteRows, toRead, triedWords } from "./facts.js";

const fileId = path => "file-" + path.replace(/[^A-Za-z0-9]+/g, "-");

/** A switch. `on`: is it pressed? */
const toggle = (id, on, says, { val, name, by } = {}) => html`<button type="button" class="s-sw" role="switch" id="${id}" data-act="k-switch"${val && html` data-val="${val}"`}
  aria-checked="${String(on)}"${name ? html` aria-label="${name}"` : html` aria-labelledby="${by}"`}><i></i>${says}</button>`;
const maySwitch = s => !s.readOnly && (s.state === "works" || s.state === "off");
const allOff = s => maySwitch(s) && (s.hooks.length > 1 || s.allOff) && html`<section class="pane k-decide"><div><h2 id="${s.prefix ?? ""}k-all-name">All hooks off for now</h2>
  <p>${s.allOff ? "AMC runs none of them. Their text and your trust stay." : "AMC then runs none of them, until you switch them on again."}</p></div>${toggle((s.prefix ?? "") + "k-all", s.allOff, s.allOff ? "On" : "Off", { val: s.prefix, by: (s.prefix ?? "") + "k-all-name" })}</section>`;

/** One hook. `tried`: what the last try of it showed. `locked`: it belongs to the organisation. */
function card(hook, s, { locked = false } = {}) {
  const tried = !locked && s.tried?.[hook.id], at = hook.id.replace(MINE, ""), file = !locked && s.files.find(one => one.path === hook.file);
  return html`<li class="pane k-card" id="hook-${hook.id.replace(":", "-")}">
    <h3>${locked && ico("lock", 20)}<span>${hook.sentence}</span>${!locked && maySwitch(s) && !s.allOff
      && toggle("k-on-" + hook.id.replace(":", "-"), !hook.off, hook.off ? "Off" : "On", { val: hook.id, name: "Run " + hook.program })}</h3>
    ${hook.misses && !tried && html`<p>${hook.misses.words}</p>`}
    ${hook.stopped && !tried && html`<p>AMC does not start this hook here${hook.mayRefuse && ", so it refuses everything that the hook checks"}. ${hook.stopped}</p>`}
    ${!locked && hook.file === null && html`<p class="soft">This program stands ${s.prefix ? "somewhere else" : "outside the folder"}. AMC does not notice when it changes.</p>`}
    ${hook.notes.length > 0 && facts(noteRows(hook.notes))}
    ${!locked && html`<div class="actions">${file && btn("Show the program", { act: "k-show", val: fileId((s.prefix ?? "") + file.path) })}
      ${s.state === "works" && !hook.off && !s.readOnly && !s.leftOut && btn(s.trying === hook.id ? "It runs…" : "Try it", { act: "k-try", val: hook.id, off: !!s.trying })}</div>`}
    <div role="status">${tried && html`<p class="k-tried">${triedWords(tried, hook.misses)}</p>${tried.messages && html`<pre class="k-out">${tried.messages}</pre>`}`}</div>
    <div class="pro">${facts([["Listens to", hook.matcher], ["Runs", html`<code>${hook.command.join(" ")}</code>`], ["Has", hook.seconds + " seconds"], ["Number", at]])}</div></li>`;
}

const lines = text => text.replace(/\n$/, "").split("\n").map(line => html`<i>${line || " "}</i>`);
/** One file whole, by its lines. */
export const program = (file, open, prefix = "") => html`<details class="k-file" id="${fileId(prefix + file.path)}"${open && html` open`}><summary>${ico("file")}
  <span><strong>${file.path}</strong>${file.bytes !== undefined && html`<small>${file.bytes} bytes</small>`}</span>${ico("down", 20)}</summary>
  ${file.text === null ? html`<p>AMC cannot show this file. Look at it yourself before you decide.</p>`
    : html`${file.hidden > 0 && html`<p>${count(file.hidden, "sign")} in this file cannot be seen. AMC shows ${file.hidden === 1 ? "it" : "them"} here as numbers, such as [U+202E].</p>`}<pre tabindex="0" aria-label="${file.path}"><code>${lines(file.text)}</code></pre>`}</details>`;

const mark = { "+": "k-new", "-": "k-old" };
/** A line that is new or gone says so with its sign too, not by its colour alone. */
const difference = text => text.split("\n").slice(2).map(line => html`<i class="${mark[line[0]] ?? ""}">${line || " "}</i>`);
function whatChanged({ changed }) {
  if (!changed) return "";
  return html`<section><h2>What is different</h2>
    ${!changed.kept && html`<p class="soft">AMC did not keep the text of last time. ${changed.files.length ? "These files changed:" : "It cannot say which file changed."}</p>`}
    ${changed.files.map(({ path, diff }) => diff === null ? html`<p class="k-name"><code>${path}</code>${changed.kept && html` <span class="soft">AMC cannot show the difference in this file.</span>`}</p>`
      : html`<h3 class="k-name"><code>${path}</code></h3><pre class="k-diff" tabindex="0" aria-label="What is different in ${path}"><code>${difference(diff)}</code></pre>`)}</section>`;
}

function decision(s) {
  if (s.readOnly) return "";
  if (toRead(s.state)) return html`<section class="pane k-decide"><div><h2>Trust exactly this version</h2>
    <p>A hook runs with your rights, outside the fence. A change to any of these files needs a new look.</p></div>${btn("Trust it", { act: "k-trust", val: s.prefix, go: true })}</section>`;
  if (!s.trustedBefore) return "";
  return html`<section class="pane k-decide"><div><h2>${s.state === "gone" ? "The file does not come back?" : maySwitch(s) ? "You trust this version" : "You trusted these hooks before"}</h2>
    <p>${s.state === "gone" ? s.prefix ? "Stop trusting it, and your AIs can work again without these hooks." : "Stop trusting it, and your AIs can work in this folder again without hooks." : "A change to any of these files needs a new look."}</p></div>
    ${btn("Stop trusting it", { act: "k-untrust", val: s.prefix, go: s.state === "gone" })}</section>`;
}

const mayAdd = s => !s.readOnly && ["none", "works", "off"].includes(s.state);
function first() {
  return html`<section class="pro"><h2>By hand</h2><p class="soft">This one asks your own program before an AI writes or changes a file. Put it into .amc/hooks.json, and the program into .amc/hooks/guard.js.</p>
    <pre class="k-out"><code>${EXAMPLE}</code></pre><div class="actions">${btn("Copy it", { act: "amc-copy", val: EXAMPLE })}</div>
    <p class="soft">The program reads the action as JSON. When it ends with code 2, AMC refuses the action and shows the first line of its error output.</p></section>`;
}

const organisation = (s, { label, why, hooks }) => html`<section><h2>Required by your organisation</h2><p class="soft">${why}</p>
  <ul class="k-cards">${hooks.map(hook => card(hook, s, { locked: true }))}</ul><p class="pro soft">${label}</p></section>`;

/** The person's own hooks for all folders. Their numbers and files carry a sign before them, so that a click means the right ones. */
export const mineOf = ({ mine, readOnly, tried, trying }) => ({ ...mine, prefix: MINE, readOnly, tried, trying, hooks: mine.hooks.map(hook => ({ ...hook, id: MINE + hook.id })) });
function yours(s) {
  const m = mineOf(s), open = toRead(m.state);
  if (m.state === "none") return "";
  return html`<section><h2>Yours, in all folders</h2><p class="soft">${m.leftOut ?? m.why}</p>
    ${!s.readOnly && m.leftOut === null && m.state !== "off" && html`<section class="pane k-decide"><div><h3 id="k-here-name">In this folder</h3>
      <p>${m.here ? "They are on here too, and come before the hooks of this folder." : "They do not run here. In other folders they stay as they are."}</p></div>${toggle("k-here", m.here, m.here ? "On" : "Off", { val: "here", by: "k-here-name" })}</section>`}
    ${m.hooks.length > 0 && html`<ul class="k-cards">${m.hooks.map(hook => card(hook, m))}</ul>`}
    ${allOff(m)}${whatChanged(m)}
    ${m.files.length > 0 && html`<div class="k-files">${m.files.map(file => program(file, open, MINE))}</div>`}
    ${open ? decision(m) : html`<div class="${m.state === "gone" ? "" : "pro"}">${decision(m)}</div>`}
    <div class="pro">${facts([["File", m.path], ["Fingerprint", m.mark ?? "Unavailable"]])}</div></section>`;
}

export function hooksView(s) {
  const fallback = unavailable(s, "Hooks");
  if (fallback) return fallback;
  const [known, fresh] = heading(s), open = toRead(s.state);
  return html`${notice(s)}${lede(known, fresh, trustStep(s.why).words)}
    ${s.state === "folder-not-trusted" && html`<div class="actions">${trustButton(true)}</div>${cmd("amc trust workspace", "The same in the terminal")}`}
    ${mayAdd(s) && html`<div class="actions"${s.state === "none" && html` data-lamp`}>${btn("New hook", { to: "./hooks?new=1", icon: "plus", go: s.state === "none" })}${btn("Take over hooks", { to: "./hooks?take=1" })}</div>`}
    ${s.state === "none" && first()}
    ${s.hooks.length > 0 && html`<section><h2 class="sr">Your hooks</h2><ul class="k-cards">${s.hooks.map(hook => card(hook, s))}</ul></section>`}
    ${allOff(s)}
    ${s.hooks.some(one => one.off) && html`<p class="pro soft">The word for it stands in the hooks file. An AMC from before this switch refuses every action in the folder while something is off.</p>`}
    ${whatChanged(s)}
    ${s.files.length > 0 && html`<section><h2>${open ? "Read all of it" : "The programs"}</h2><div class="k-files">${s.files.map(file => program(file, open))}</div></section>`}
    ${decision(s)}
    ${yours(s)}
    ${s.organisation && organisation(s, s.organisation)}
    ${s.state === "works" && html`<p class="soft">Each chat counts how often its hooks ran. ${link("./agent-runs", "Look at the chats")}</p>`}
    ${counted(s, "k-again")}
    <section class="pro"><h2>In a terminal</h2>${facts([["File", s.path], ["Fingerprint", s.mark ?? "Unavailable"]])}
      ${cmd("amc native-extension hooks inspect", "The same as here")}${s.mark && open && cmd("amc native-extension hooks trust --sha256 " + s.mark, "Trust exactly this version")}</section>`;
}

export const confirmSwitch = (hook, off, prefix = "") => html`<h2 tabindex="-1">${hook ? (off ? "Switch this hook off" : "Switch this hook on") : off ? "Switch all hooks off for now" : "Switch the hooks on again"}</h2>
  ${hook && html`<p>${hook.sentence}</p>`}<p>${off ? "Nothing stands in its place while it is off." : "The program then runs again, with your rights, outside the fence."}</p>
  ${secret("k-switched", hook ? hook.id : prefix, off ? "Switch off" : "Switch on")}`;

export const confirmHere = on => html`<h2 tabindex="-1">${on ? "Run your hooks in this folder" : "Switch your hooks off in this folder"}</h2>
  <p>${on ? "Your hooks for all folders then run here too, with your rights, outside the fence." : "Nothing stands in their place here. In other folders they stay as they are."}</p>
  ${secret("k-switched-here", on ? "on" : "", on ? "Switch on" : "Switch off")}`;

export const confirmHooks = (trust, prefix = "") => html`<h2 tabindex="-1">${trust ? "Trust these hooks" : "Stop trusting these hooks"}</h2>
  <p>${trust ? "The programs then run at every step they listen to, with your rights, outside the fence."
    : `Then AMC refuses every action of an AI ${prefix ? "where they are on" : "in this folder"}, until somebody trusts the file again or takes it away.`}</p>
  ${secret("k-confirm", prefix + (trust ? "trust" : "untrust"), trust ? "Trust it" : "Stop trusting it")}`;
