// A new hook: two ready ones, and with Pro one of your own. The page sends the choices; AMC makes the files, shows them, and writes them after the password.
import { html } from "../look/html.js";
import { btn } from "../look/kit.js";
import { back, lede, trustFirst } from "../look/parts/facts.js";
import { change, get, loadMine, notice, unavailable, writes } from "../mine/common.js";
import { takePassword } from "../skills/actions.js";
import { secret } from "../skills/view.js";
import { MOMENTS, TOOL_MOMENTS } from "./facts.js";
import { program } from "./view.js";

export const loadNew = ({ me }) => loadMine(me, "hooks", async () => ({ start: await get("hooks/form"), typed: {} }));

const field = (id, label, control, hint = "") => html`<label class="field-in" for="${id}"><span>${label}</span>${control}${hint && html`<small id="${id}-hint">${hint}</small>`}</label>`;
const picks = (id, name, options, chosen) => html`<select id="${id}" name="${name}">${options.map(([value, words]) => html`<option value="${value}"${value === chosen && html` selected`}>${words}</option>`)}</select>`;
const send = html`<div class="actions"><button type="submit" class="btn">Look at it</button></div>`;

/** A program that lies in the folder is no hook, because a hook runs outside the fence. */
export const asCheck = html`As a check it runs inside the fence, after each answer that changed files: <a href="./ai-rules#checks">Checks after a change</a>.`;
function formatCard({ start, typed }) {
  const { formatters } = start, chosen = formatters.find(one => one.name === typed.formatter);
  return html`<li class="pane k-card"><h2>Put each changed file in order</h2>
    <p>After an AI changed files, a program that you have tidies their spaces and lines.</p>
    ${formatters.length === 0 ? html`<p class="soft">AMC found no such program on this computer. It looks for gofmt, ruff, shfmt, clang-format and Prettier, outside this folder. Install one, then open this page again.</p>`
      : html`<form data-act="n-look" data-val="format">${field("n-formatter", "Program", picks("n-formatter", "formatter", formatters.map(one => [one.name, `${one.name}, for ${one.endings.slice(0, 4).map(end => "." + end).join(" ")}${one.endings.length > 4 ? " and more" : ""}`]), chosen?.name))}${send}</form>`}
    <p class="soft">Does your project bring its own, such as Prettier, ESLint or Black? ${asCheck}</p></li>`;
}
const keepCard = ({ typed }) => html`<li class="pane k-card"><h2>Keep the AI away from certain files</h2>
  <p>Before an AI reads, changes or names one of these, AMC refuses the action.</p>
  <form data-act="n-look" data-val="keep">${field("n-names", "Files and folders, one on each line",
    html`<textarea id="n-names" name="names" rows="4" required spellcheck="false" autocapitalize="off" aria-describedby="n-names-hint" placeholder="${".env\n*.pem\nletters/private"}">${typed.names ?? ""}</textarea>`, "A * stands for any letters. A name without a slash counts in every folder.")}${send}</form></li>`;

const RUNS = [["sh", "A script for sh"], ["node", "A script for Node.js"], ["python3", "A script for Python"], ["program", "A program on this computer"]];
const ownForm = ({ typed }) => html`<section class="pro"><h2>One of your own</h2>
  <p class="soft">The hook reads the action as JSON. When it ends with code 2 at a moment where it may refuse, AMC refuses the action and shows the first line of its error output. In AMC_HOOK_FILES stand the full paths of the files, one on each line.</p>
  <form class="k-own" data-act="n-look" data-val="own">
    ${field("n-event", "When it runs", picks("n-event", "event", MOMENTS, typed.event ?? "PreToolUse"))}
    ${field("n-tools", "Tools", html`<input id="n-tools" name="tools" type="text" maxlength="256" spellcheck="false" autocapitalize="off" autocomplete="off" aria-describedby="n-tools-hint" placeholder="fs.write, fs.edit" value="${typed.tools ?? ""}">`, "Exact names, or the start of a name with *. Empty for every tool.")}
    ${field("n-seconds", "Seconds it may take, at most 60", html`<input id="n-seconds" name="seconds" type="number" min="1" max="60" required value="${typed.seconds ?? "10"}">`)}
    ${field("n-runs", "What runs", picks("n-runs", "runs", RUNS, typed.runs ?? "sh"))}
    <div class="k-by-script">${field("n-script", "The script", html`<textarea id="n-script" name="script" rows="10" maxlength="65536" spellcheck="false" autocapitalize="off">${typed.script ?? ""}</textarea>`)}</div>
    <div class="k-by-program">${field("n-path", "Its whole path", html`<input id="n-path" name="path" type="text" maxlength="1024" spellcheck="false" autocapitalize="off" autocomplete="off" aria-describedby="n-path-hint" placeholder="/usr/local/bin/my-check" value="${typed.path ?? ""}">`, "It has to stand outside this folder. For a hook in all your folders it has to stand outside every project. An AI could change one inside.")}</div>
    ${send}</form></section>`;

/** One folder or all of them. A place that takes no new hook now says why. */
function where({ start, typed }) {
  const open = [["", "Only in this folder", start.not], ["1", "In all my folders", start.notEverywhere]], shut = open.find(([, , not]) => not);
  return html`<div class="k-where">${field("n-where", "Where does it count?", picks("n-where", "where", open.filter(([, , not]) => !not), typed.everywhere ? "1" : ""),
    shut ? html`“${shut[1]}” is not open now. ${trustFirst(shut[2])}` : "Hooks for all folders stand in AMC's own folder. No project brings them along or changes them.")}</div>`;
}

/** Exactly what will stand there, before the password. */
const words = form => form?.kind === "import" ? { title: "Take them over", yes: "Take them over", here: ["Your hooks are here.", "You trust them."] }
  : { title: "Add this hook", yes: "Add it", here: ["Your hook is here.", "You trust it."] };
export const look = ({ shown, form, typed }) => html`${lede("Read it first.", "This is what AMC writes.", `${shown.why ? shown.why.replace(/\.?$/, ". ") : ""}${shown.sentence}`)}
  ${shown.warnings.length > 0 && html`<ul class="points">${shown.warnings.map(words => html`<li>${words}</li>`)}</ul>`}
  <section><h2>The new files</h2>${typed?.everywhere && html`<p class="soft">AMC keeps them in its own folder on this computer, not in this one.</p>`}<div class="k-files">${shown.writes.map(file => program(file, true))}</div></section>
  ${shown.beside.length > 0 && html`<section><h2>These stand there already</h2><p class="soft">Your yes covers them too.</p><div class="k-files">${shown.beside.map(file => program(file, false))}</div></section>`}
  <section class="pane k-decide"><div><h2>${words(form).title}</h2><p>${shown.counts}</p></div><div class="actions">${btn(form?.kind === "import" ? "Choose again" : "Change it", { act: "n-back" })}${btn(words(form).yes, { act: "n-add", go: true })}</div></section>`;

export const newHooksAreHere = s => html`${lede(...words(s.form).here, s.added)}<div class="actions" data-lamp>${btn("Open Hooks", { to: "./hooks", go: true })}</div>`;

export function newHookView(s) {
  const fallback = unavailable(s, "Hooks");
  if (fallback) return fallback;
  const way = back("./hooks", "Hooks");
  if (s.added) return html`${way}${newHooksAreHere(s)}`;
  if (s.readOnly || (s.start.not && s.start.notEverywhere)) return html`${way}${notice(s)}${lede("A new hook.", "Not now.", s.start.not ?? "")}`;
  if (s.shown) return html`${way}${look(s)}`;
  return html`${way}${lede("A new hook.", "What should it do?", "It runs with your rights, outside the fence. Where hooks run, AMC does not start Claude Code or Codex as helpers.")}
    ${where(s)}
    <ul class="k-cards">${formatCard(s)}${keepCard(s)}</ul>${ownForm(s)}`;
}

/** What the person typed, as the address takes it. */
function formOf(kind, typed) {
  if (kind === "import") return { kind, ids: typed.ids };
  if (kind === "format") return { kind, formatter: typed.formatter };
  if (kind === "keep") return { kind, names: typed.names.split("\n").map(name => name.trim()).filter(Boolean) };
  const runs = typed.runs === "program" ? { by: "program", path: typed.path.trim() } : { by: "script", language: typed.runs, text: typed.script };
  return { kind, event: typed.event, tools: TOOL_MOMENTS.includes(typed.event) ? typed.tools : "", seconds: Number(typed.seconds), runs };
}
const missing = ({ kind, names, runs, ids }) => kind === "import" ? ids.length === 0 && "Tick at least one hook first." : kind === "keep" ? names.length === 0 && "Name at least one file or folder." || names.length > 20 && "Name at most 20."
  : kind === "own" && (runs.by === "program" ? !runs.path && "Write the whole path of the program." : !runs.text.trim() && "Write the script first.");

const everywhere = typed => typed?.everywhere ? { everywhere: true } : {};

export const newHookActs = {
  "n-back": (_, b, api) => { api.draw({ shown: null }); document.querySelector("#main h1")?.focus(); },
  "n-add": (_, b, api) => api.show(html`<h2 tabindex="-1">${words(api.state.form).title}</h2><p>${api.state.shown.sentence}</p><p>${api.state.shown.counts}</p>${secret("n-confirm", "", words(api.state.form).yes)}`, { label: "Confirm your decision", look: "ask" }),
  ...writes({
    "n-look": async (kind, control, api) => {
      const typed = { ...api.state.typed, ...Object.fromEntries(new FormData(control)), ids: new FormData(control).getAll("ids") }, form = formOf(kind, typed), empty = missing(form);
      const place = document.getElementById("n-where");
      if (place) typed.everywhere = place.value === "1";
      else if (kind === "import") typed.everywhere = control.dataset.where === "all";
      if (empty) { api.toast(empty, { stay: true }); return; }
      const shown = await change(api, "hooks/form", { form, ...everywhere(typed) });
      api.draw({ typed, form, shown });
      scrollTo(0, 0);
      document.querySelector("#main h1")?.focus();
    },
    "n-confirm": async (_, control, api) => {
      const password = takePassword(control), { form, shown, typed } = api.state;
      if (!password) return;
      await change(api, "hooks/add", { form, mark: shown.mark, password, ...everywhere(typed) });
      api.shut();
      api.draw({ added: shown.counts, shown: null, typed: {} });
      document.querySelector("#main h1")?.focus();
    }
  })
};
