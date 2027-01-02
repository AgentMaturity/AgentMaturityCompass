// The kinds of helper of this folder: the owner makes one, adds a ready one, changes one and switches one off.
import { apiNativeRequest } from "../../api.js";
import { fill, html } from "../../look/html.js";
import { btn } from "../../look/kit.js";
import { owner } from "../../home/facts.js";
import { change } from "../../mine/common.js";
import { close } from "../../self/parts.js";
import { note } from "./note.js";

const KINDS = "helper-kinds";
const TOOLS = { ls: "See which files there are", glob: "Find files by their name", grep: "Search in files", "fs.read": "Read files" };
const MODES = { plan: "Only reads and plans", default: "Asks before it changes something", "accept-edits": "Asks before everything but files (not in a chat)", untrusted: "Asks before every step, also before reading" };
const EMPTY = { name: "", description: "", body: "", tools: Object.keys(TOOLS), maxSteps: null, minutes: null, permissionMode: null, skills: null };
/** What a person puts into a chat, so that the AI hands the task to this helper. */
const words = name => `Use the helper ${name} for this: `;

/** The way to the page that holds the plans. It says itself who may sign one. */
const SCHEDULES = { title: "Schedules", find: "schedule plan every day morning cron routine loop reminder at set times", text: "AMC asks an AI at the times you choose. Each answer becomes a chat.",
  control: btn("Open Schedules", { to: "./schedules" }) };

const read = () => apiNativeRequest(`/api/v1/${KINDS}`);
const again = async (api) => note(api, "helpers", await read());

const buttons = ({ name, on, problem, place }) => html`<div class="actions">
  ${!problem && btn(html`Open<span class="sr"> ${name}</span>`, { act: "helpers-open", val: place, quiet: true })}
  ${!problem && on && btn(html`Copy the words that call it<span class="sr"> ${name}</span>`, { act: "amc-copy", val: words(name), icon: "copy", quiet: true })}
  ${(on || !problem) && btn(html`${on ? "Switch off" : "Switch on"}<span class="sr"> ${name}</span>`, { act: "helpers-switch", val: place, quiet: true })}</div>`;

const row = (kind) => ({ title: kind.name, find: "helper subagent agent kind", control: buttons(kind),
  text: kind.problem ? html`AMC cannot use this file. Open it in an editor: <code>${kind.place}</code><span class="pro"> ${kind.problem}</span>`
    : html`${!kind.on && html`<strong>Switched off.</strong> `}${kind.description}<span class="pro"> <code>${kind.place}</code></span>` });

function lines(data, { me }) {
  const title = "Kinds of helper", find = "helper subagent sub-agent agents preset role reviewer new ready";
  if (!owner(me)) return [SCHEDULES, { title, find, text: "An owner makes them for this folder. The AI of a chat can use each one." }];
  if (!data) return [SCHEDULES, { title, find, text: data === undefined ? "One moment." : "AMC could not read the folder .amc/agents. Open this page again." }];
  const left = data.ready.filter(({ name }) => !data.kinds.some(kind => kind.name === name));
  return [SCHEDULES, { title, find, text: "Each one has its own words and its own limits. The AI of a chat with helpers picks one, or you name it.",
    result: !data.used && html`AMC uses them only in a folder that you trust. <a href="./folders">Look at this folder</a>`,
    control: html`<div class="actions">${left.length > 0 && btn("Add a ready one", { act: "helpers-ready" })}${btn("From Claude Code", { act: "helpers-claude" })}${btn("New", { act: "helpers-new", icon: "plus" })}</div>` }, ...data.kinds.map(row)];
}

const field = (id, label, help, control) => html`<label for="${id}">${label}</label><small id="${id}-help">${help}</small>${control}`;
const stays = (leftOut) => leftOut?.length > 0 && html`<h3>Stays behind</h3><ul>${leftOut.map(({ what, why }) => html`<li><strong>${what}:</strong> ${why}</li>`)}</ul>`;
const CHANGES = ["fs.write", "fs.edit", "bash"];
/** Simple asks for three things. The limits stand in Pro, and Simple keeps them as they are. */
function form(kind, isNew, data) {
  const all = [...new Set([...Object.keys(TOOLS), ...(kind.tools ?? [])])], has = kind.tools ?? all;
  return html`<form class="y-invite s-helper" data-act="helpers-save" data-val="${isNew ? "" : kind.sha256}"${isNew && kind.sha256 && html` data-from="${kind.sha256}"`}${kind.tools === null && html` data-any="yes"`} autocomplete="off">
    <h2 tabindex="-1">${isNew ? "New kind of helper" : kind.name}</h2>
    ${stays(kind.leftOut)}
    ${(kind.tools ?? CHANGES).some(tool => CHANGES.includes(tool)) && html`<p>In a chat this helper only reads, unless you let the helpers of that chat do more. You find that under “Helpers may” in Pro.</p>`}
    ${isNew ? field("helper-name", "Name", "Small letters, numbers and dashes, for example price-reader.", html`<input id="helper-name" name="name" value="${kind.name}" required maxlength="64" spellcheck="false" autocapitalize="none" aria-describedby="helper-name-help">`)
      : html`<input type="hidden" name="name" value="${kind.name}">`}
    ${field("helper-when", "When to use it", "The AI reads this to choose a helper.", html`<textarea id="helper-when" name="description" rows="2" required maxlength="512" aria-describedby="helper-when-help">${kind.description}</textarea>`)}
    ${field("helper-words", "What it does", "Your words to the helper: how to work, and what to answer.", html`<textarea id="helper-words" name="body" rows="8" required aria-describedby="helper-words-help">${kind.body}</textarea>`)}
    <div class="pro"><fieldset><legend>Tools it may use</legend><small>It never gets a tool that the chat itself lacks. Usually the helpers of a chat only read.</small>
      ${all.map(tool => html`<label class="y-pick"><input type="checkbox" name="tools" value="${tool}"${has.includes(tool) && html` checked`}><span>${TOOLS[tool] ?? tool}</span></label>`)}</fieldset>
      ${field("helper-steps", "Most steps", "1 to 256. Empty: as many as the chat allows.", html`<input id="helper-steps" name="maxSteps" type="number" min="1" max="256" value="${kind.maxSteps ?? ""}" aria-describedby="helper-steps-help">`)}
      ${field("helper-minutes", "Most minutes", "Empty: the limit of the chat. A longer time than the chat allows does not count.", html`<input id="helper-minutes" name="minutes" type="number" min="0" step="any" value="${kind.minutes ?? ""}" aria-describedby="helper-minutes-help">`)}
      ${field("helper-mode", "When it asks you", "It can ask more often than the chat, never less. If it would ask less, it does not start. A question about reading needs the same yes as a bigger change.", html`<select id="helper-mode" name="permissionMode" aria-describedby="helper-mode-help"><option value="">As the chat does</option>
        ${data.modes.map(mode => html`<option value="${mode}"${mode === kind.permissionMode && html` selected`}>${MODES[mode] ?? mode}</option>`)}</select>`)}
      ${field("helper-skills", "Skills it may load", "Names with commas between them. Empty: the skills of the chat.", html`<input id="helper-skills" name="skills" value="${kind.skills?.join(", ") ?? ""}" spellcheck="false" aria-describedby="helper-skills-help">`)}</div>
    <p id="helper-problem" role="alert"></p>
    <div class="actions"><button type="submit" class="btn go">Save the helper</button>${close("Not now")}</div></form>`;
}
const open = (api, kind, isNew = false) => api.show(form(kind, isNew, api.state.data.helpers), { label: isNew ? "New kind of helper" : kind.name, look: "ask" });

const number = text => text === "" ? null : Number(text);
function typed(control) {
  const data = new FormData(control), tools = data.getAll("tools"), all = [...control.querySelectorAll("[name=tools]")];
  const skills = data.get("skills").split(",").map(one => one.trim()).filter(Boolean);
  return { name: data.get("name"), description: data.get("description"), body: data.get("body"), maxSteps: number(data.get("maxSteps")), minutes: number(data.get("minutes")),
    // A file that names no tools keeps it so, as long as nobody took one away.
    tools: control.dataset.any && tools.length === all.length ? null : tools,
    permissionMode: data.get("permissionMode") || null, skills: skills.length > 0 ? skills : null };
}

const kindAt = (api, place) => api.state.data.helpers.kinds.find(kind => kind.place === place);

export const helpers = {
  id: "helpers", group: "helpers",
  load: async (me) => owner(me) ? read() : {},
  lines,
  more: () => false,
  acts: {
    "helpers-new": (_, __, api) => open(api, EMPTY, true),
    "helpers-open": (place, _, api) => open(api, kindAt(api, place)),
    "helpers-ready"(_, __, api) {
      const { ready, kinds } = api.state.data.helpers;
      api.ask("Add a ready one", "All three only read. You see the words before they are saved, and you can change them.",
        html`${ready.filter(({ name }) => !kinds.some(kind => kind.name === name)).map(({ name, description }) => html`<section><h3>${name}</h3><p>${description}</p>${btn(html`Look at it<span class="sr"> ${name}</span>`, { act: "helpers-take", val: name })}</section>`)}`);
    },
    "helpers-take": (name, _, api) => open(api, { ...EMPTY, ...api.state.data.helpers.ready.find(one => one.name === name) }, true),
    async "helpers-claude"(_, __, api) {
      api.say("Looking for the helpers of Claude Code…");
      const { found } = await apiNativeRequest(`/api/v1/${KINDS}/claude-code`);
      note(api, "helpers", { found });
      if (found.length === 0) return api.ask("From Claude Code", "AMC found no helpers in .claude/agents, in this folder or in yours.");
      const many = found.filter(({ kind }) => kind).length;
      api.ask("From Claude Code", `Read ${many === 1 ? "it" : "them"} before you save. The files in Claude Code stay as they are.`,
        html`${found.map(({ from, kind, problem, leftOut }, at) => html`<section><h3>${kind?.name ?? from}</h3>${kind ? html`<p>${kind.description}</p><p><small>${from}</small></p><pre class="s-helper-words" tabindex="0">${kind.body}</pre>
          <p><small>It may use: ${kind.tools === null ? "every tool that the chat lets a helper use" : kind.tools.map(tool => TOOLS[tool] ?? tool).join(", ")}</small></p>${stays(leftOut)}${btn(html`Change it first<span class="sr"> ${kind.name}</span>`, { act: "helpers-copy", val: at, quiet: true })}` : html`<p>${problem}</p>`}</section>`)}
          ${many > 0 && html`<p id="helper-problem" role="alert"></p><div class="actions">${btn(many === 1 ? "Save this helper" : `Save all ${many}`, { act: "helpers-copy-all", go: true })}</div>`}`);
    },
    /** One after the other, as they were shown. One that does not work out is named, and the others stay saved. */
    async "helpers-copy-all"(_, control, api) {
      control.disabled = true;
      const names = [], problems = [];
      for (const { kind, sha256 } of api.state.data.helpers.found) if (kind) {
        try { names.push((await change(api, KINDS, { seen: null, kind, from: sha256 })).name); }
        catch (error) { if (error.status !== 400 && error.status !== 409) throw error; problems.push(`${kind.name}: ${error.message}`); }
      }
      await again(api);
      if (problems.length > 0) return fill(document.getElementById("helper-problem"), html`${problems.join(" ")}${names.length > 0 && ` Added ${names.join(", ")}.`}`);
      api.shut();
      api.toast(`Added ${names.join(", ")}. New chats with a folder and helpers can use ${names.length === 1 ? "it" : "them"}.`);
    },
    "helpers-copy"(at, _, api) {
      const { kind, sha256, leftOut } = api.state.data.helpers.found[at];
      open(api, { ...kind, sha256, leftOut }, true);
    },
    async "helpers-save"(seen, control, api) {
      const before = api.state.data.helpers.kinds.find(({ sha256 }) => seen && sha256 === seen), problem = control.querySelector("#helper-problem");
      fill(problem, html``);
      let saved;
      // The words stay in the box, so the person can mend them.
      try { saved = await change(api, KINDS, { seen: seen || null, kind: typed(control), ...(control.dataset.from && { from: control.dataset.from }) }); }
      catch (error) { if (error.status === 400 || error.status === 409) return fill(problem, html`${error.message}`); throw error; }
      api.shut();
      await again(api);
      api.toast(before ? `Saved ${saved.name}. New chats use it.` : `Added ${saved.name}. In a new chat with a folder and helpers, write: ${words(saved.name)}…`);
    },
    async "helpers-switch"(place, _, api) {
      const { name, on, sha256 } = kindAt(api, place);
      try { await change(api, `${KINDS}/switch`, { name, on: !on, seen: sha256 }); } finally { await again(api); }
      api.toast(on ? `Switched off ${name}. The file stays.` : `Switched on ${name}. New chats use it.`);
    }
  }
};
