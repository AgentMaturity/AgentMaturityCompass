// The page says what the server says. It decides nothing itself, and words from files and servers are shown as text.
import { html } from "../look/html.js";
import { btn, cmd } from "../look/kit.js";
import { back as wayBack, trustFirst } from "../look/parts/facts.js";
import { table } from "../look/parts/table.js";
import { account, owner, rolesOf, time } from "../self/facts.js";
import { close, earlierFolder, lead, reviewWorking, waiting } from "../self/parts.js";
import { commandServers } from "./commandServers.js";
import { openFolders } from "./openFolders.js";
import { commandSites, siteTicks } from "./commandSites.js";
import { afterWeb, commandLimits, commandNames, keysInFiles } from "./fenceLimits.js";
import { myChecks } from "./myChecks.js";

const mayChange = s => owner(s.me) && !!s.me.nativeCsrfToken && !s.readOnly;
/** The list itself can change only while no signed plan fixes it. The number of people for a yes can change then too. */
const mayChangeList = s => mayChange(s) && !s.rules.problem;

/** The button of a row. Only an owner sees a switch, and everybody sees the way to another page. */
function action(s, { action: does }, name) {
  if (!does) return "";
  if (does.page) return btn(does.label, { to: `./${does.page}` });
  if (!mayChange(s)) return "";
  if (does.commands) return btn(does.label, { act: "commands" });
  const words = does.on ? "Switch on" : "Switch off";
  return html`<button type="button" class="btn" data-act="switch" data-val="${JSON.stringify(does)}" aria-label="${words}: ${name}">${words}</button>`;
}

/** Whether the own yes of an owner who works alone is enough. It stands with the row about commands, with the one about web pages, and for each tool program with its row. */
function ownYes(s, one) {
  if (one.id === "programs") return mayChange(s) && (s.rules.programs ?? []).map(({ id, on, refusal }) => (on || refusal === null)
    && btn(on ? `Ask two people again for ${id}` : `Make my own yes enough for ${id}`, { act: "switch", val: JSON.stringify({ ownYes: on ? "two" : "on", program: id }) }));
  const { commands, sites: web } = s.rules, rule = one.id === "commands" ? commands?.state === "on" && commands.ownYes : one.id === "web" && one.on && web?.ownYes;
  if (!rule || !mayChange(s)) return "";
  const act = value => ({ act: "switch", val: JSON.stringify({ ownYes: value, for: one.id }) });
  if (rule.on) return btn("Ask two people again", act("two"));
  return rule.refusal === null ? btn("Make my own yes enough", act("on")) : "";
}

export const mayReadEarlier = me => account(me) && me.roles?.some(role => ["OWNER", "AUDITOR"].includes(role));

/** Who changed the rules when, and the way back to the list after a change. */
function earlierLists(s) {
  if (!mayReadEarlier(s.me)) return "";
  const lists = s.earlier;
  return html`<section class="block"><h2>Earlier rules</h2>
    ${!lists ? html`<p role="alert">AMC could not read the earlier rules. Open the page again.</p>` : lists.length === 0 ? html`<p>Nobody has changed these rules yet.</p>`
      : html`<ul class="card i-rows">${lists.map(({ digest, at, who, words, why }) => html`<li class="i-row"><div>${at !== null && html`<h3>${time(at)}${who && html` · <bdi>${who}</bdi>`}</h3>`}
        ${words.map(text => html`<p dir="auto">${text}</p>`)}${why && html`<p><small>${why}</small></p>`}</div>
        ${!why && mayChangeList(s) && html`<button type="button" class="btn" data-act="switch" data-val="${JSON.stringify({ back: digest })}" aria-label="Put this one back: ${at === null ? words[0] : time(at)}">Put this one back</button>`}</li>`)}</ul>`}</section>`;
}

const LISTS = { never: "Never runs", always: "Always asks", skip: "Runs without a question" }, ONLY = { starts: "Only what begins with this may run", exact: "Only exactly this may run" };
const option = chosen => ([value, words]) => html`<option value="${value}"${value === chosen && html` selected`}>${words}</option>`;
const ruleLine = (s, list, entry, words) => html`<li><code dir="auto">${words}</code>${mayChangeList(s) && html`<button type="button" class="btn quiet" data-act="switch"
  data-val="${JSON.stringify({ rule: { list, text: entry, on: false } })}" aria-label="Remove: ${words}">Remove</button>`}</li>`;

const rulesOf = (s, list, title, entries) => entries.length > 0 && html`<h3>${title}</h3><ul class="i-list">${entries.map(text => ruleLine(s, list, text, text))}</ul>`;

/** Which commands. The lists of the only commands that may run at all are for Pro. */
function which(s, one) {
  const rules = s.rules.commands?.rules;
  if (one.id !== "commands" || !rules) return "";
  const { never, byHand, always, skip, asks, looking, starts, exact, notes } = rules, only = [...starts.map(text => ["starts", text]), ...exact.map(text => ["exact", text])];
  return html`<details class="i-which" id="which-commands"${s.which === "commands" && html` open`}><summary>Which commands</summary>
    ${mayChangeList(s) && html`<form data-act="addRule" class="i-add"><label class="i-wide" for="rule-text">Command<input id="rule-text" name="text" required maxlength="300" autocomplete="off" spellcheck="false" dir="auto" placeholder="git push" aria-describedby="rule-hint"></label>
      <label for="rule-list">What happens<select id="rule-list" name="list">${Object.entries(LISTS).filter(([list]) => list !== "skip" || asks === null).map(option(s.list))}<optgroup class="pro" label="Nothing else may run">${Object.entries(ONLY).map(option(s.list))}</optgroup></select></label>
      <button class="btn" type="submit">Add</button>
      <p id="rule-hint">Never and Always asks hold for all commands that begin with these words. The rule git push also catches <code>sudo git push</code>, <code>/usr/bin/git push</code>, <code>git -C . push</code> and <code>bash -c "git push"</code>. It does not see what a script does inside.</p></form>`}
    ${mayChangeList(s) && html`${s.sentences > 0 && html`<p>${s.sentences === 1 ? "1 sentence here forbids a command, and no rule holds it." : `${s.sentences} sentences here forbid a command, and no rule holds it.`}</p>`}
      <button type="button" class="btn" data-act="sentences">Find rules in AGENTS.md and CLAUDE.md</button>`}
    ${mayChangeList(s) && looking.length > 0 && html`<p>Agents may look around without a question, for example with ${looking.join(", ")}.</p><button type="button" class="btn" data-act="switch" data-val='{"looking":true}'>Let agents look around</button>`}
    ${asks !== null && html`<p>${asks}</p>${asks.startsWith("First close") && mayChangeList(s) && filesButton({ commands: true }, "Close them for commands")}`}
    ${notes.map(text => html`<p>${text}</p>`)}
    ${only.length > 0 && html`<p>Only ${only.length === 1 ? "1 command" : `${only.length} kinds of commands`} may run here.<span class="simple-only"> Switch to Pro to see them.</span></p>`}
    ${never.length > 0 && html`<h3>Never</h3><ul class="i-list">${never.map(({ entry, words }) => ruleLine(s, "never", entry, words))}</ul>`}
    ${rulesOf(s, "always", "Always asks", always)}${rulesOf(s, "skip", asks === null ? "Runs without a question" : "Would run without a question, and asks for now", skip)}
    ${byHand.length > 0 && html`<p>${byHand.length === 1 ? "1 more rule was" : `${byHand.length} more rules were`} written by hand.</p>`}
    <div class="pro">${byHand.length > 0 && html`<h3>Written by hand</h3><ul class="i-list">${byHand.map(entry => ruleLine(s, "never", entry, entry))}</ul>`}
      ${only.length > 0 && html`<h3>Only these commands</h3><ul class="i-list">${only.map(([list, text]) => ruleLine(s, list, text, list === "exact" ? `${text} (exactly)` : text))}</ul>`}</div></details>`;
}

const filesButton = (change, words, name = words) => html`<button type="button" class="btn" data-act="switch" data-val="${JSON.stringify({ closed: change })}" aria-label="${name}">${words}</button>`;
/** Which files stay closed by their name, for the file tools and for commands. */
function closed(s, one) {
  const files = s.rules.closed, may = mayChangeList(s);
  if (one.id !== "read" || !files) return "";
  return html`<details class="i-which" id="which-closed"${s.which === "closed" && html` open`}><summary>Secret files</summary>
    ${files.usual.length > 0 && html`<p>${files.usual.length} usual names of files with keys and passwords are closed for every tool that opens files.</p>
      <details><summary>See them</summary><p><bdi>${files.usual.join(", ")}</bdi></p></details>`}
    ${files.open > 0 && html`<p>${files.open === 1 ? "1 usual name is" : `${files.open} usual names are`} open here.</p>${may && filesButton({ all: "usual" }, "Close them")}`}
    ${files.differ && html`<p>The tools that open files do not all close the same names.</p>${may && filesButton({ all: "same" }, "Make them the same")}`}
    ${may && html`<form data-act="closeName" class="i-add"><label for="close-name">Close more files</label>
      <input id="close-name" name="name" required maxlength="128" autocomplete="off" autocapitalize="none" spellcheck="false" dir="auto" placeholder="customers.csv" aria-describedby="close-hint">
      <button class="btn" type="submit">Close</button><p id="close-hint">The name of a file or a folder. A star stands for any letters, for example *.sqlite. The name counts in every folder here.</p></form>`}
    ${files.own.length > 0 && html`<h3>Closed by an owner</h3><ul class="i-list">${files.own.map(name => html`<li><code dir="auto">${name}</code>${may && html`<button type="button" class="btn quiet" data-act="switch"
      data-val="${JSON.stringify({ closed: { name, on: false } })}" aria-label="Open again: ${name}">Open again</button>`}</li>`)}</ul>`}
    ${files.byHand.length > 0 && html`<div class="pro"><h3>Written by hand</h3><ul class="i-list">${files.byHand.map(name => html`<li><code dir="auto">${name}</code></li>`)}</ul></div>`}
    ${files.notes.map(text => html`<p>${text}</p>`)}
    ${may && files.commands === "open" && filesButton({ commands: true }, "Close them for commands too")}
    ${may && files.commands === "closed" && filesButton({ commands: false }, "Let commands open them")}</details>`;
}

const siteList = (s, use, title, names) => names.length > 0 && html`<h3>${title}</h3><ul class="i-list">${names.map(name => html`<li><code dir="auto">${name}</code>${mayChangeList(s) && html`<button type="button" class="btn quiet" data-act="switch"
  data-val="${JSON.stringify({ site: { name, on: false, for: use } })}" aria-label="Remove: ${name}">Remove</button>`}</li>`)}</ul>`;
/** Which web sites agents may open. A site to search with is for Pro, and so are the sites of programs outside the chat. */
function sites(s, one) {
  const { pages, search, broad } = s.rules.sites ?? { pages: [], search: [], broad: [] };
  if (one.id !== "web" || !s.rules.sites || (!mayChangeList(s) && pages.length + search.length + broad.length === 0)) return "";
  return html`<details class="i-which" id="which-sites"${s.which === "sites" && html` open`}><summary>Which sites</summary>
    ${mayChangeList(s) && html`<form data-act="addSite" class="i-add"><label class="i-wide" for="site-name">Name of the site<input id="site-name" name="name" required maxlength="300" autocomplete="off" autocapitalize="none" spellcheck="false" dir="auto" placeholder="docs.python.org" aria-describedby="site-hint"></label>
      <label class="pro" for="site-for">What for<select id="site-for" name="for"><option value="pages">Open its pages</option><option value="search"${s.use === "search" && html` selected`}>Search the web with it</option></select></label>
      <button class="btn" type="submit">Add</button>
      <p id="site-hint">Agents may open pages on this site and on no other. The name counts exactly: docs.python.org does not open python.org.</p></form>`}
    ${pages.length > 0 ? siteList(s, "pages", "Agents may open", pages) : html`<p>No site is on the list, so nothing opens.</p>`}
    ${search.length + broad.length > 0 && html`<div class="pro">${siteList(s, "search", "Agents may search with", search)}
      ${broad.length > 0 && html`<h3>Programs that work through ToolHub</h3><p>Here a name also opens every site below it.</p><ul class="i-list">${broad.map(name => html`<li><code dir="auto">${name}</code></li>`)}</ul>`}</div>`}</details>`;
}

const row = (s, one) => html`<li class="i-row"><div><h2>${one.title}</h2><p>${one.sentence}</p>${ownYes(s, one)}${which(s, one)}${commandSites(s, one, mayChangeList(s))}${commandServers(s, one, mayChangeList(s))}${commandNames(s, one, mayChangeList(s))}${commandLimits(s, one, mayChangeList(s))}${afterWeb(s, one, mayChangeList(s))}${closed(s, one)}${openFolders(s, one, mayChangeList(s))}${sites(s, one)}${myChecks(s, one, mayChangeList(s))}${keysInFiles(s, one, mayChangeList(s))}</div>${action(s, one, one.title)}</li>`;

function tool(s, one) {
  return [html`<strong>${one.label}</strong><br><code>${one.name}</code>`, one.kind,
    html`${one.now}${one.why && html`<br><small>${one.why}</small>`}${one.details.length > 0 && html`<details><summary>Details</summary>
      <ul>${one.details.map(text => html`<li dir="auto">${text}</li>`)}</ul></details>`}`,
    action(s, one, one.label)];
}

const ANSWERS = { yes: "Yes.", asks: "It asks first.", never: "Never." };
/** "Would this run?": AMC looks at the rules and starts nothing. */
function tryIt(s) {
  const { tried, agents = [] } = s;
  return html`<section class="block" aria-labelledby="try-title"><h2 id="try-title">Would this run?</h2>
    <form data-act="tryIt" class="i-add"><label for="try-text">A command, a file or a web address</label>
      <input id="try-text" name="text" required maxlength="8192" autocomplete="off" autocapitalize="none" spellcheck="false" dir="auto" placeholder="npm test" aria-describedby="try-hint">
      ${agents.length > 1 && html`<label class="pro" for="try-agent">Agent<select id="try-agent" name="agent">${agents.map(({ id }) => html`<option value="${id}"${id === s.agent && html` selected`}>${id}</option>`)}</select></label>`}
      <button class="btn" type="submit">Look</button><p id="try-hint">AMC starts nothing here. It only looks at the rules.</p></form>
    ${tried && html`<div data-result>${tried.why ? html`<p>${tried.why}</p>` : html`<p><code dir="auto">${tried.text}</code></p><dl class="i-tried">${tried.rows.map(one => html`<dt>${one.what}</dt><dd><strong>${ANSWERS[one.is]}</strong> ${one.sentence.replace(/^It asks first\.\s*/, "")}</dd>`)}</dl>
      ${tried.roles.length > 0 && html`<p class="pro">These roles can say yes: ${rolesOf(tried.roles)}.</p>`}`}</div>`}</section>`;
}

/** A chat sent the person here, for example to choose a check for a goal. */
function toChat() {
  const from = new URLSearchParams(globalThis.location?.search), chat = from.get("chat"), agent = from.get("agent");
  return chat && wayBack(`./chat?${new URLSearchParams({ ...(agent && { agent }), chat })}`, "Back to the chat");
}

export function view(s) {
  const pending = waiting(s, "What an AI may do");
  if (pending) return pending;
  const { rules } = s;
  return html`${toChat()}${lead("What an AI may do", "These rules count for every AI in this folder.", owner(s.me) ? "" : "Only an owner can change them.")}
    ${rules?.earlier && html`<p class="y-said">${earlierFolder} ${rules.earlier} ${reviewWorking(mayChange(s) && !s.me.isAdmin)}</p>`}
    ${s.message && html`<p class="y-said" data-result>${s.message}</p>`}
    ${!rules && html`<p role="alert">AMC could not read the rules now. Open the page again.</p>`}
    ${rules?.problem && html`<p role="alert">${rules.problem}</p>`}
    ${rules?.rows.length > 0 && html`${tryIt(s)}<ul class="card i-rows">${rules.rows.map(one => row(s, one))}</ul>
    ${mayChangeList(s) && html`<p class="i-bring" id="bring"><button type="button" class="btn quiet" data-act="bring">Bring rules from Claude Code or Codex</button></p>`}
    <div class="pro"><section class="block"><h2>All tools</h2><div class="card i-tools">${table(["Tool", "Kind", "What happens now", "Switch"], rules.tools.map(one => tool(s, one)))}</div></section>
      <p>These rules also count for Claude Code, Gemini CLI, pi and DeepSeek Harness, when AMC's hooks control them here.</p>
      <p>Private chats: ${rules.privateChats ? "allowed" : "not allowed"}. <a class="link" href="./settings#rules">Change this in Settings</a></p>
      <p>Fingerprint of the list: <code class="i-print">${rules.digest}</code></p>
      ${cmd("amc tools list", "The same list in a terminal.")}${cmd("amc tools sign", "Sign the list after you changed the file yourself.")}
      ${earlierLists(s)}</div>`}`;
}

const tick = (name, words, on) => html`<label class="y-pick"><input type="checkbox" id="${name}" name="${name}" value="1"${on && html` checked`}>${words}</label>`;
/** Offered only where one yes is enough, because a rule cannot take the question to two people away. */
const lookingTick = (more, on) => html`<fieldset>${tick("looking", "Let it look around without asking", on)}<p>Commands that only look then run by themselves, for example ls src and cat README.md.${more}</p></fieldset>`;
/** Why the ticks of this form do not go together, or null. */
export const ticksRefusal = (form, fields) => fields.has("looking") && form.elements.ownYes && !fields.has("ownYes") ? "Looking around without asking needs your own yes. Tick that too, or take this tick away." : null;
/** What a command can reach, before the owner decides. Every tick is off, but the own yes and the looking around are set when commands come on for the first time in an ordinary folder of one person. The paper after it names both before the signature. */
export const commandsForm = ({ about, ownYes: { refusal }, oneYes, lookFirst }, web, sets) => html`<form class="y-invite" data-act="askCommands"><h2 tabindex="-1">Let agents run commands here?</h2>
  ${about.map(text => html`<p>${text}</p>`)}
  ${siteTicks(sets)}
  ${refusal === null ? html`<fieldset>${tick("ownYes", "My own yes is enough to run a command", lookFirst)}<p>You work here alone. Without this tick two people have to say yes, so no command can run yet.</p></fieldset>${lookingTick(" This needs the tick above.", lookFirst)}` : html`<p>${refusal}</p>${oneYes && lookingTick("", lookFirst)}`}
  ${web && !web.on && web.refusal === null && html`<fieldset>${tick("ownYesWeb", "My own yes is enough to open web pages")}</fieldset>`}
  <div class="actions"><button class="btn go" type="submit">Read what changes</button>${close("Cancel")}</div></form>`;

/** One web site, with everything that a page of it needs before a yes opens it. @param {string} site @param {any} own */
export const pagesForm = (site, own) => html`<form class="y-invite" data-act="askPages"><h2 tabindex="-1">Open web pages here?</h2>
  <p>Agents may then ask to open pages of <strong><bdi>${site}</bdi></strong>. AMC asks before each page and shows its whole address. All other sites stay closed.</p>
  ${own && !own.on && (own.refusal === null ? html`<fieldset>${tick("ownYesWeb", "My own yes is enough to open web pages")}<p>You work here alone. Without this tick two people have to say yes, so no page can open yet.</p></fieldset>` : html`<p>${own.refusal}</p>`)}
  <div class="actions"><button class="btn go" type="submit">Read what changes</button>${close("Cancel")}</div></form>`;

const where = ({ file, line }) => html`<small><bdi>${file}</bdi>, line ${line}</small>`;
/** Sentences from the folder are text and nothing else. None is ticked. */
export const sentencesForm = ({ refusal, ready, later, without, more }) => html`<form class="y-invite i-said" data-act="askSentences"><h2 tabindex="-1">Rules in your own sentences</h2>
  ${refusal !== null ? html`<p>${trustFirst(refusal)}</p>` : ready.length === 0 ? html`<p>No sentence here gives a new rule.</p>` : html`<p>Tick what you want as a rule.</p>`}
  ${ready.length > 0 && html`<fieldset>${ready.map((one, i) => html`<label class="y-pick"><input type="checkbox" id="said-${i}" name="said" value="${i}"><span><span dir="auto">${one.text}</span>${where(one)}
    <strong>${LISTS[one.list]}:</strong>${one.commands.map(text => html`<code dir="auto">${text}</code>`)}</span></label>`)}</fieldset>`}
  ${later > 0 && html`<p>${later === 1 ? "1 more sentence gives a rule." : `${later} more sentences give a rule.`} Sign these first, then look again.</p>`}
  ${without.length > 0 && html`<details><summary>${without.length + more === 1 ? "1 sentence gives no rule" : `${without.length + more} sentences give no rule`}</summary><ul>${without.map(one => html`<li><span dir="auto">${one.text}</span><br>${where(one)}<br>${one.why}</li>`)}</ul></details>`}
  <div class="actions">${ready.length > 0 && html`<button class="btn go" type="submit">Read what changes</button>`}${close(ready.length > 0 ? "Cancel" : "Close")}</div></form>`;

const BROUGHT = { ...LISTS, closed: "Closes these files" };
/** The person chooses the file, and AMC looks nowhere by itself. */
export const bringForm = () => html`<form class="y-invite" data-act="readBring"><h2 tabindex="-1">Bring rules from Claude Code or Codex</h2>
  <p>AMC takes only what makes it stricter: what never runs, what always asks, and files that stay closed. You tick each rule first.</p>
  <label class="field-in" for="bring-file">Choose the file</label><input id="bring-file" name="file" type="file" required accept=".json,.rules" aria-describedby="bring-hint">
  <p id="bring-hint"><small>Claude Code: <code>.claude/settings.json</code>. Codex: a file with the ending <code>.rules</code> in <code>.codex/rules</code>. On a Mac, Command, Shift and the full stop show hidden folders.</small></p>
  <p><small>From another folder with AMC, in a terminal: <code>amc rules bring ../other-folder</code></small></p>
  <div class="actions"><button class="btn go" type="submit">Read this file</button>${close("Cancel")}</div></form>`;
/** Text from the file is text and nothing else. None is ticked. */
export const broughtForm = ({ file, rules, without, had, allowed }) => html`<form class="y-invite i-said" data-act="askBring"><h2 tabindex="-1">Rules in <bdi>${file}</bdi></h2>
  ${rules.length === 0 ? html`<p>No rule in this file gives a new rule here.</p>` : html`<p>Tick what you want here too.</p><fieldset>${rules.map((one, i) => html`<label class="y-pick"><input type="checkbox" id="brought-${i}" name="brought" value="${i}">
    <span><code dir="auto">${one.from}</code><strong>${BROUGHT[one.list]}:</strong><code dir="auto">${one.text}</code></span></label>`)}</fieldset>`}
  ${had > 0 && html`<p>${had === 1 ? "1 rule stands here already." : `${had} rules stand here already.`}</p>`}
  ${allowed > 0 && html`<p>${allowed === 1 ? "1 rule there lets commands" : `${allowed} rules there let commands`} run without a question. AMC brings none of them. Decide here which of them may.</p>`}
  ${without.length > 0 && html`<details><summary>${without.length === 1 ? "1 rule does not come along" : `${without.length} rules do not come along`}</summary><ul>${without.map(one => html`<li><code dir="auto">${one.from}</code><br>${one.why}</li>`)}</ul></details>`}
  <div class="actions">${rules.length > 0 && html`<button class="btn go" type="submit">Read what changes</button>`}${close(rules.length > 0 ? "Cancel" : "Close")}</div></form>`;

const checkQuestion = one => one.keep ? one.instead ? "Change this check?" : one.keep.length === 1 ? "Add this check?" : "Add these checks?" : one.remove ? "Remove this check?" : "Change when AMC checks?";
const question = ({ checks, limits, keys, on, commands, pages, search, rule, looking, back, folder, closed: files, reach, servers, site, sentences, bring, ownYes: own }) => checks ? checkQuestion(checks) : keys !== undefined ? keys ? "Keep keys out of files?" : "Let an AI write keys into files?" : limits ? limits.afterWeb ? "Change what happens after the web?" : limits.name ? limits.on ? "Let commands have this value?" : "Take this value away from commands?" : limits.numbers ? "Change these numbers?" : limits.home === "open" ? "Open your home folder for commands?" : "Close your home folder for commands?" : sentences || bring ? "Add these rules?" : folder ? folder.on ? "Let this agent read this folder?" : "Close this folder?" : servers ? servers.port ? servers.on ? "Let commands use this port?" : "Close this port for commands?" : servers.on ? "Let commands start servers?" : "Let commands start no servers?" : reach ? reach.on ? "Let commands reach this?" : "Close this for commands?" : site ? site.on ? "Open this site for agents?" : "Take this site off the list?" : looking && !commands ? "Let agents look around without a question?" : files ? files.on === false || files.commands === false ? "Open these files again?" : "Close these files?" : back ? "Put these rules back?" : rule ? rule.on ? "Add this rule?" : "Remove this rule?" : pages ? search ? "Let agents search the web?" : "Open web pages here?" : commands ? "Let agents run commands here?" : own === "on" ? "Is your own yes enough?" : own ? "Ask two people again?" : on ? "Switch this on?" : "Switch this off?";
const ANSWERED = { never: "refused", asks: "asks first", free: "runs without a question", open: "not refused" };
/** Last week again. The numbers come first, and each step is for Pro. Its words are text and nothing else. */
const week = ({ words, shown }) => html`<h3>Last week with this change</h3>${words.map(text => html`<p>${text}</p>`)}
  ${shown.length > 0 && html`<details class="pro"><summary>See the steps</summary><ul>${shown.map(one => html`<li><small>${time(one.at)} · ${one.tool}</small><br>${one.text && html`<code dir="auto">${one.text}</code><br>`}Now: ${ANSWERED[one.was]}. With this change: ${ANSWERED[one.would]}.</li>`)}</ul></details>`}`;
/** A question to one person or two, a check, and what a command finds inside the fence, stand in no list that AMC could compare. */
const comparable = change => !(typeof change.ownYes === "string" || change.pages !== undefined || change.checks || change.limits || change.folder || change.closed?.commands !== undefined);
/** What the owner reads before signing. Every point that is less strict has its own tick, and one yes that is enough needs the password.
 * @param {{ words: readonly string[], weaker: readonly string[], also: readonly string[], password?: boolean, lastWeek?: any }} seen @param {any} change */
export const review = ({ words, weaker, also, password, lastWeek }, change) => html`<form class="y-invite i-said" data-act="sign"><h2 tabindex="-1">${question(change)}</h2>
  ${words.map(text => html`<p dir="auto">${text}</p>`)}
  ${also.length > 0 && html`<h3>What else happens</h3><ul>${also.map(text => html`<li>${trustFirst(text)}</li>`)}</ul>`}
  ${lastWeek ? week(lastWeek) : comparable(change) && html`<button type="button" class="btn quiet" data-act="week">Compare with last week</button>`}
  ${weaker.map((text, i) => html`<label class="y-warning"><bdi>${text}</bdi>
    <span><input required type="checkbox" id="weaker-${i}" name="weaker" value="${i}"> Yes, allow this</span></label>`)}
  ${password && html`<label class="field-in" for="rules-word">Your password</label><input id="rules-word" name="password" type="password" autocomplete="current-password" required maxlength="1024">`}
  <div class="actions"><button class="btn go" type="submit">Sign this change</button>${close("Cancel")}</div></form>`;
