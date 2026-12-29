// One row for every setting, for the settings page and for the box in the chat. The server sends the words, the value and
// what the value can be (src/settings/register.ts). `does` names the acts of the page: "set" for set-choice, "tune" for tune-choice.
import { html } from "../look/html.js";
import { ico } from "../look/icons.js";
import { btn, seg } from "../look/kit.js";
import { fontNote } from "../look/letters.js";
import { OWN_FIELDS } from "./ownFields.js";

/** A value for data-val: the name of the setting and the choice. */
const NAMED = "=";
export const nameOf = (id) => `set-${id.replaceAll(".", "-")}`;
/** The control of a setting on the page: a field, a switch, or the pressed one of a few buttons. */
export const controlOf = (id) => document.querySelector(`#${nameOf(id)}, #${nameOf(id)}-row [aria-pressed=true]`);
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
/** What counts without a choice of the person: what the organisation chose to begin with, or what AMC came with. */
export const beganWith = (one) => one.start ?? one.control.default;

/** Without an account this browser holds the changes, so they stand over what the server says. The settings of an account are not offered then. */
export const settingsNow = ({ me, view, here }) => view.settings.filter(({ group }) => !me.thisComputer || group !== "account").map((one) => one.from === "organisation" || !(one.id in here) || same(here[one.id], one.control.default)
  ? one : { ...one, value: here[one.id], from: "you" });

/** The settings that count for everybody here (src/settings/keptSettings.ts), each with what AMC says about its file. */
const keptRows = ({ me, kept }) => {
  const files = new Map((kept?.files ?? []).map((one) => [one.file, one]));
  return (kept?.settings ?? []).map((one) => ({ ...one, problem: files.get(one.file).problem, locked: !me.roles?.includes("OWNER") || files.get(one.file).seen === null }));
};
export const rowsOf = (s) => [...settingsNow(s), ...keptRows(s)];

/** Words in a field, as the setting keeps them. An empty field goes back to what the setting began with. */
export function typedValue({ control }, words) {
  const text = words.trim();
  if (text === "") return null;
  const lines = text.split("\n").map((line) => line.trim()).filter(Boolean);
  if (control.kind === "number") return Number(text);
  if (control.kind === "list") return lines;
  if (control.kind === "map") return Object.fromEntries(lines.map((line) => line.split(NAMED)).map(([name, ...rest]) => [name.trim(), rest.join(NAMED).trim()]));
  return control.lines ? words : text;
}
export const typedWords = (value) => Array.isArray(value) ? value.join("\n")
  : value && typeof value === "object" ? Object.entries(value).map(([name, words]) => `${name} = ${words}`).join("\n") : value ?? "";

/** What an empty number means: `empty` of the setting, or no limit. */
const emptyWords = ({ empty = "No limit" }) => empty;

/** The words for what a setting has now, for the voice of the page. */
export const valueWords = ({ control, value }) => control.kind === "choice" ? control.values[value] : typeof value === "boolean" ? value ? "On" : "Off"
  : control.kind === "number" && value !== null ? `${value}${control.unit ? ` ${control.unit}` : ""}` : value === null ? emptyWords(control)
  : control.kind === "list" && control.values ? value.map((key) => control.values[key]).join(", ") || "Nothing ticked"
  : control.kind === "list" ? value.join(", ") || "Nothing set" : "";

function field(one, name, does) {
  const { control, id, value } = one, fixed = control.kind === "number" && one.offered?.length === 0; // AMC decides it for this AI
  const off = (one.locked || ["organisation", "ai"].includes(one.from) || fixed) && html` disabled`;
  const what = html`id="${name}" name="words" data-setting="${id}" aria-labelledby="${name}-title" aria-describedby="${name}-help"${off}`;
  if (OWN_FIELDS[id]) return OWN_FIELDS[id](one, name, Boolean(off));
  if (control.kind === "switch") return html`<button type="button" class="s-sw" role="switch" id="${name}" data-act="${does}-switch" data-val="${id}"
    aria-checked="${String(value)}" aria-labelledby="${name}-title" aria-describedby="${name}-help"${off}><i></i>${value ? "On" : "Off"}</button>`;
  if (control.kind === "choice") {
    // A browser puts numbers before words, and "AMC decides" stands first.
    const choices = Object.entries(control.values).sort(([a], [b]) => (b === "auto") - (a === "auto")).filter(([key]) => !one.offered || key === control.default || key === value || one.offered.includes(key));
    if (choices.length <= 3 && !off) return seg(`${does}-choice`, id + NAMED + value, choices.map(([key, words]) => [id + NAMED + key, words]), one.title);
    // Keep the name on the select too when the heading scrolls out of a short settings sheet.
    return html`<select ${what} aria-label="${one.title}">${choices.map(([key, words]) => html`<option value="${key}"${key === value && html` selected`}>${words}</option>`)}</select>`;
  }
  if (control.kind === "number") return html`<span class="s-number"><input type="number" inputmode="decimal" ${what} min="${control.min}" max="${control.max}" step="${control.step ?? 1}"
    value="${fixed ? "" : value ?? ""}" placeholder="${fixed ? "Automatic" : beganWith(one) ?? emptyWords(control)}">${control.unit && html`<span>${control.unit}</span>`}</span>`;
  if (control.kind === "list" && control.values) {
    const ticks = Object.entries(control.values).filter(([key]) => !one.offered || one.offered.includes(key) || value.includes(key));
    return html`<div class="pills" role="group" id="${name}" tabindex="-1" aria-labelledby="${name}-title" aria-describedby="${name}-help">${ticks.map(([key, words]) =>
      html`<button type="button" class="pill" data-act="${does}-tick" data-val="${id + NAMED + key}" aria-pressed="${String(value.includes(key))}"${off}>${value.includes(key) && ico("check", 18)}<span>${words}</span></button>`)}</div>`;
  }
  const long = control.kind !== "text" || control.lines;
  return html`<form class="s-words" data-act="${does}-words" data-val="${id}">${long
    ? html`<textarea ${what} rows="${control.kind === "text" ? 4 : 3}" spellcheck="${String(control.kind === "text")}">${typedWords(value)}</textarea>`
    : html`<input type="text" ${what} maxlength="${control.longest}" value="${value ?? ""}">`}
    ${!off && html`<button type="submit" class="btn">Save</button>`}</form>`;
}

const WIDE = ["text", "list", "map"];
/** Where a value comes from, when the person can change it with one press or cannot change it at all. */
const from = (one, does) => ({
  organisation: html`<span>Your organisation set this for this computer. <a href="./settings#rules">All its rules</a></span>`,
  default: does === "set" && one.start !== undefined && html`<span>Your organisation chose this to begin with. You can change it.</span>`,
  chat: html`<button type="button" class="s-back" data-act="${does}-back" data-val="${one.id}" aria-label="As usual: ${one.title}">As usual</button>`,
  you: does === "set" && html`<button type="button" class="s-back" data-act="set-back" data-val="${one.id}" aria-label="${one.control.kind === "map" ? "Put all back" : "Put back"}: ${one.title}">${one.control.kind === "map" ? "Put all back" : "Put back"}</button>`,
  workspace: !one.locked && html`<button type="button" class="s-back" data-act="set-back" data-val="${one.id}" aria-label="Put back: ${one.title}">Put back</button>`
})[one.from];

/** A note that names the page People and roles leads to the choice there. */
const inNote = (words) => { const [before, after] = words.split("People and roles"); return after === undefined ? words : html`${before}<a href="./users#sign-in-rules">People and roles</a>${after}`; };

export function row(one, does = "set") {
  const name = nameOf(one.id);
  return html`<li class="s-row${WIDE.includes(one.control.kind) ? " wide" : ""}${one.pro ? " pro" : ""}" id="${name}-row" tabindex="-1">
    <div><h3 id="${name}-title">${one.title}</h3><p id="${name}-help">${one.help}</p>
      ${one.reads?.[one.value] && html`<details class="s-reads"><summary>Read the words</summary><p>${one.reads[one.value]}</p></details>`}
      ${[one.careful, one.note, one.id === "look.own-letters" && fontNote(one.value)].filter(Boolean).map((words) => html`<p class="s-note">${inNote(words)}</p>`)}
      ${one.own && one.from !== "ai" && html`<p class="s-note">${one.value === "own" && one.own.note} <a href="./about-you#v-way">${one.own.written ? "Change your own way" : "Write your own way"}</a></p>`}
      <p class="s-from">${from(one, does)}${one.file && html`<span>For everybody here</span>`}
        ${does === "set" && one.takesEffect !== "At once" && html`<span>${one.takesEffect}</span>`}<code class="pro">${one.id}</code></p></div>
    ${!(one.control.kind === "number" && one.offered?.length === 0 && one.value === null) && field(one, name, does)}</li>`; // this AI takes no number: only the note says why
}

export const backButton = (count) => count > 0 && btn("Put everything back", { act: "set-all-back", quiet: true });
