// "Checks after a change": commands such as npm test that AMC runs after an answer that changed files (src/rules/myChecks.ts).
import { html } from "../look/html.js";
import { btn } from "../look/kit.js";
import { close } from "../self/parts.js";

const KINDS = { static: "Looks at the text or tidies it", runtime: "Runs the tests", system: "Runs everything" };
const FROM = { usual: "A usual name for tests", owner: "Added by an owner" };
const long = seconds => seconds < 60 ? `${seconds} seconds` : Math.ceil(seconds / 60) === 1 ? "1 minute" : `${Math.ceil(seconds / 60)} minutes`;
const change = (value, words, name = words, look = "btn") => html`<button type="button" class="${look}" data-act="switch" data-val="${JSON.stringify({ checks: value })}" aria-label="${name}">${words}</button>`;

const row = (one, may) => html`<li><span><strong>${one.title}</strong>${one.title !== one.command && html`<br><code dir="auto">${one.command}</code>`}
    ${!one.allowed && html`<br>The rules here do not allow this command, so AMC cannot run it.`}
    <small class="pro">${KINDS[one.kind]}, at most ${long(one.seconds)}.${one.fix && html` When it fails, the AI reads: <bdi>${one.fix}</bdi>`}</small></span>
  ${may && html`<span class="i-do">${!one.byHand && btn(html`Change<span class="sr">: ${one.title}</span>`, { act: "checkForm", val: one.id })}${change({ remove: one.id }, "Remove", `Remove: ${one.title}`, "btn quiet")}</span>`}</li>`;

/** @param {any} s @param {any} one the row @param {boolean} may an owner reads the page, and the list can change now */
export function myChecks(s, one, may) {
  const mine = s.rules.checks;
  if (one.id !== "change" || !mine) return "";
  const { checks, before, watch, compared, refusal } = mine, some = checks.length > 0;
  return html`<details class="i-which" id="which-checks"${(s.which === "checks" || globalThis.location?.hash === "#checks") && html` open`}><summary>Checks after a change</summary>
    <p>${some ? "AMC runs these after each answer that changed files. When one fails, the AI gets one more try." : "A check is a command, for example npm test. AMC runs it after each answer that changed files, and when it fails, the AI gets one more try. No check is on the list yet. A command that tidies your files fits here too, for example npm run format."}</p>
    ${refusal && html`<p>${refusal}</p>`}
    ${some && html`<ul class="i-list">${checks.map(check => row(check, may))}</ul>`}
    ${may && !refusal && checks.length < 8 && html`<div class="actions">${btn("Find my checks", { act: "findChecks" })}${btn("Add a check", { act: "checkForm", val: "" })}</div>`}
    ${some && html`<p>You can run them yourself too: press “Run my checks” on the page of changed files, or type <code>/checks</code> in a chat in the terminal.</p>
      ${may && change({ before: !before }, before ? "Do not run them before the first change" : "Run them once before the first change")}
      <p>${before ? "They also run once before the first change of an answer. So the AI knows what failed already." : "Then the AI knows what failed already, before it changed anything. An answer takes longer."}</p>
      ${may && change({ tests: watch.length === 0 }, watch.length === 0 ? "Tell me when the AI changes my test files" : "Do not tell me about test files")}
      <p>${watch.length === 0 ? "An AI can make a check pass by changing the test. AMC then says so under the answer." : "AMC says so under an answer that changed a test file, or a file that one of your checks names and runs, for example check.sh."}</p>
      ${watch.length > 0 && html`<details class="pro"><summary>Which files</summary><ul class="i-list">${compared.map(({ name, from, check }) => name === null ? html`<li><span><code dir="auto">${check}</code><small>AMC cannot tell which files this check runs.</small></span></li>` : html`<li><span><code dir="auto">${name}</code><small>${FROM[from] ?? `Your check runs it: ${check}`}</small></span>${may && from !== "check" && change({ watch: { name, on: false } }, "Remove", `Remove: ${name}`, "btn quiet")}</li>`)}</ul>
        ${may && html`<form data-act="addWatch" class="i-add"><label class="i-wide" for="watch-name">File or folder<input id="watch-name" name="name" required maxlength="256" autocomplete="off" autocapitalize="none" spellcheck="false" dir="auto" placeholder="tests" aria-describedby="watch-hint"></label>
          <button class="btn" type="submit">Add</button><p id="watch-hint">One star stands for any letters in a name, and two stars for any folders. For example **/*.test.js.</p></form>`}</details>`}`}</details>`;
}

/** A new check, or one that stands on the list. @param {any} [one] */
export const checkForm = one => html`<form class="y-invite i-check" data-act="askCheck" data-val="${one?.id ?? ""}"><h2 tabindex="-1">${one ? "Change this check" : "Add a check"}</h2>
  <label for="check-command">Command</label><input id="check-command" name="command" required maxlength="1000" autocomplete="off" autocapitalize="none" spellcheck="false" dir="auto" placeholder="npm test" value="${one?.command ?? ""}">
  <div class="pro"><label for="check-title">Name</label><input id="check-title" name="title" maxlength="160" autocomplete="off" dir="auto" placeholder="Without a name, the command" value="${one && one.title !== one.command ? one.title : ""}">
    <label for="check-kind">What it does</label><select id="check-kind" name="kind" aria-describedby="check-kind-hint">${Object.entries(KINDS).map(([kind, words]) => html`<option value="${kind}"${kind === (one?.kind ?? "runtime") && html` selected`}>${words}</option>`)}</select>
    <p id="check-kind-hint"><small>They run in this order. When one fails, the later kinds wait.</small></p>
    <label for="check-minutes">Longest time in minutes</label><input id="check-minutes" name="minutes" type="number" min="1" max="10" required value="${one ? Math.ceil(one.seconds / 60) : 2}">
    <label for="check-fix">When it fails, tell the AI</label><input id="check-fix" name="fix" maxlength="500" autocomplete="off" dir="auto" placeholder="Run npm run lint:fix first." value="${one?.fix ?? ""}"></div>
  <div class="actions"><button class="btn go" type="submit">Read what changes</button>${close("Cancel")}</div></form>`;

/** The names come from AMC, and the script is text from the project. None is ticked when there is no room for all. */
export const foundForm = ({ found, refused }, room) => html`<form class="y-invite i-said" data-act="askFound"><h2 tabindex="-1">${found.length > 0 ? "Checks of this project" : "AMC found no new check"}</h2>
  ${found.length > 0 ? html`<p>Tick what AMC should run after a change.</p><fieldset>${found.map((one, i) => html`<label class="y-pick"><input type="checkbox" id="found-${i}" name="found" value="${i}"${found.length <= room && !one.note && html` checked`}>
    <span><code>${one.command}</code><small>${one.script ? html`Now: <code dir="auto">${one.script}</code>` : `From ${one.from}`}${one.note && html`<br>${one.note}`}</small></span></label>`)}</fieldset>`
    : html`<p>AMC looks in package.json, Makefile, pyproject.toml, Cargo.toml and go.mod. Add your own command instead.</p>`}
  ${refused.length > 0 && html`<p>The rules here do not allow: ${refused.join(", ")}.</p>`}
  <div class="actions">${found.length > 0 && html`<button class="btn go" type="submit">Read what changes</button>`}${close(found.length > 0 ? "Cancel" : "Close")}</div></form>`;
