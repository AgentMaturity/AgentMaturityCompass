import { apiGet, apiNativeRequest, getCurrentUser, keepChoices } from "../api.js";
import { chosen, chosenHere, useChoices } from "../choices.js";
import { readApi } from "../hpKit.js";
import { search } from "../look/find.js";
import { fill, html } from "../look/html.js";
import { btn, initials } from "../look/kit.js";
import { ico, word } from "../look/icons.js";
import { keepMyWork } from "../look/parts/account.js";
import { lead, waiting } from "../self/parts.js";
import { checks, space } from "./facts.js";
import { askForCopy, morePart, moreParts } from "./more.js";
import { backButton, controlOf, row, settingsNow, typedValue, valueWords } from "./rows.js";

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

const partsOf = (s) => [...s.view.groups, ...moreParts(s)];
/** The address names a part, or one setting of it. */
export function placeAt(s, hash) {
  const asked = hash.slice(1);
  const one = s.view.settings.find(({ id }) => id === asked);
  return { part: one?.group ?? partsOf(s).find(({ id }) => id === asked)?.id ?? s.view.groups[0].id, one: one?.id ?? "" };
}

const list = (rows) => html`<ul class="s-rows">${rows.map((one) => row(one))}</ul>`;
const forFind = (one) => ({ ...one, name: one.title, text: one.help, words: `${one.find ?? ""} ${one.id.replaceAll(/[.-]/g, " ")} ${one.control.kind === "choice" ? Object.values(one.control.values).join(" ") : ""}` });

/** The right side: what was looked for, what the person changed, or one part. */
export function partView(s) {
  const all = settingsNow(s), typed = (s.typed ?? "").trim();
  if (typed || s.mine) {
    // Who looks for a setting or changed it sees it, also when Simple leaves it out of its part.
    const hits = (typed ? search(typed, all.map(forFind), 40) : all).filter((one) => !s.mine || one.from === "you").map((one) => ({ ...one, pro: false }));
    const names = new Map(partsOf(s).map(({ id, title }) => [id, title]));
    const shown = [...new Set(hits.map(({ group }) => group))].map((group) => html`<h2>${names.get(group)}</h2>${list(hits.filter((one) => one.group === group))}`);
    return html`<p class="sr" role="status">${hits.length} ${hits.length === 1 ? "setting" : "settings"}</p>${hits.length ? shown
      : html`<p class="s-none">${typed ? `No setting has the words “${typed}”. Try one word, such as “text”, “thinking” or “sound”.` : "You changed nothing yet. AMC works with what it came with."}</p>`}
      ${s.mine && !typed && backButton(hits.length)}`;
  }
  const { part } = s.at, group = partsOf(s).find(({ id }) => id === part), own = all.filter((one) => one.group === part);
  const hidden = own.filter((one) => one.pro).length;
  return html`<h2 id="set-head" tabindex="-1">${group.title}</h2><p class="s-about">${group.about}</p>
    ${part === "look" && preview(s)}${list(own.filter(({ id }) => id !== "look.theme"))}
    ${hidden > 0 && html`<p class="simple-only s-hidden">${hidden === 1 ? "One more setting is" : `${hidden} more settings are`} shown with Pro. ${btn("Show Pro", { act: "amc-detail", val: "pro", quiet: true })}</p>`}
    ${morePart(s, part)}`;
}

export function view(s) {
  const pending = waiting(s, "Settings");
  if (pending) return pending;
  const changed = settingsNow(s).filter(({ from }) => from === "you").length;
  return html`${lead("Settings.", "Make AMC yours.")}
    ${s.view.problem && html`<p class="s-problem" role="alert">${s.view.problem} ${btn("Put everything back", { act: "set-all-back" })}</p>`}
    <div class="s-tools"><label class="s-find">${ico("search", 22)}<input id="set-find" name="find" type="search" autocomplete="off" spellcheck="false" aria-label="Look for a setting"
        aria-controls="set-part" placeholder="Look for a setting, for example thinking" value="${s.typed ?? ""}"></label>
      <button type="button" class="pill" data-act="set-mine" aria-pressed="${String(Boolean(s.mine))}">What I changed <b>${changed}</b></button></div>
    <div class="s-cols"><nav class="s-parts" aria-label="Parts of the settings">${partsOf(s).map(({ id, title }) =>
      html`<a href="#${id}"${id === s.at.part && !s.mine && !s.typed && html` aria-current="true"`}>${title}</a>`)}</nav>
      <section id="set-part" class="s-part">${partView(s)}</section></div>
    <p class="s-where">${s.view.keeps ? "Your account keeps your settings." : !s.view.problem && "This browser keeps your settings until you have an account."}
      ${s.me.thisComputer && keepMyWork(s.me)}</p>`;
}

/** Only the right side: the words in the field stay as the person types them. */
export function drawPart(api) {
  const part = document.getElementById("set-part");
  if (part) fill(part, partView(api.state));
  for (const link of document.querySelectorAll(".s-parts a")) {
    if (link.hash === `#${api.state.at.part}` && !api.state.mine && !api.state.typed) link.setAttribute("aria-current", "true");
    else link.removeAttribute("aria-current");
  }
}

const settingAt = (api, id) => settingsNow(api.state).find((one) => one.id === id);
const here = () => getCurrentUser()?.settings ? {} : chosenHere();
/** A field shows what AMC keeps. Without this, a new drawing would put back what was typed there. */
export const asKept = (field) => { if (field?.defaultValue !== undefined) field.value = field.defaultValue; };

async function change(api, id, value) {
  api.set({ saving: true }); // until the answer nothing else draws the page
  const view = await keepChoices({ [id]: value }).finally(() => api.set({ saving: false }));
  asKept(controlOf(id));
  api.draw({ ...(view && { view }), here: here() });
  const one = settingAt(api, id), words = valueWords(one);
  api.say(`${one.title}${words && `: ${words}`}. Saved.`);
}

/** An answer that comes later leaves the focus on the row or the heading where the address led. */
export function fillIn(api, patch) {
  const { id } = document.activeElement;
  api.draw(patch);
  if (id) document.getElementById(id)?.focus({ preventScroll: true });
}

const LOOK = ["look.theme", "look.depth"];
/** The menu of the person changes these two without this page, so the page takes over what they chose. */
export function followLook(api) {
  const settings = api.state.view.settings.map((one) => {
    if (one.from === "organisation" || !LOOK.includes(one.id)) return one;
    const value = chosen(one.id) ?? one.control.default;
    return { ...one, value, from: value === one.control.default ? "default" : "you" };
  });
  fillIn(api, { view: { ...api.state.view, settings }, here: here() });
}

/** A part, or what the person changed, takes the place of what was looked for. */
export function open(api, patch) {
  document.getElementById("set-find").value = "";
  api.draw({ typed: "", message: "", ...patch });
}

/** A pick list or a number, as soon as the person has chosen. */
export function changed(api, field) {
  const one = settingAt(api, field.dataset.setting);
  if (!one || ["text", "list", "map"].includes(one.control.kind)) return undefined;
  if (!field.checkValidity()) { field.reportValidity(); return undefined; }
  return change(api, one.id, one.control.kind === "number" ? typedValue(one, field.value) : field.value);
}

export const acts = {
  "set-switch": (id, _, api) => change(api, id, !settingAt(api, id).value),
  "set-choice": (named, _, api) => change(api, named.split("=", 1)[0], named.slice(named.indexOf("=") + 1)),
  "set-words": (id, form, api) => change(api, id, typedValue(settingAt(api, id), form.elements.words.value)),
  async "set-back"(id, _, api) {
    await change(api, id, null);
    (controlOf(id) ?? document.querySelector("[data-act=set-mine]"))?.focus({ preventScroll: true }); // the button is gone, and in this list the row as well
  },
  "set-mine": (_, __, api) => open(api, { mine: !api.state.mine }),
  "set-all-back": (_, __, api) => api.ask("Put everything back?", "All your settings go back to what AMC came with. Your chats, your agents and the rules of the workspace stay as they are.",
    html`${btn("Put everything back", { act: "set-all-back-yes", go: true })}${btn("Keep my settings", { act: "amc-shut", quiet: true })}`),
  async "set-all-back-yes"(_, __, api) {
    const view = getCurrentUser()?.settings === undefined ? null
      : await apiNativeRequest("/api/v1/settings", { method: "DELETE", nativeCsrfToken: api.me.nativeCsrfToken, body: { confirmed: true } });
    useChoices(Object.fromEntries(Object.keys(chosenHere()).map((id) => [id, null])));
    document.querySelectorAll("[data-setting]").forEach(asKept);
    api.shut();
    api.draw({ ...(view && { view }), here: {}, mine: false });
    api.say("All settings are back.");
  },
  backup: (_, __, api) => askForCopy(api),
  async doctor(_, __, api) {
    api.say("Checking this AMC…");
    const result = await readApi("/api/v1/config/doctor").then(v => Array.isArray(v?.checks) ? v.checks : null, () => null);
    api.draw({ result, message: checks(result) });
  },
  async measure(_, __, api) {
    api.say("Measuring space…");
    api.draw({ message: space(await apiGet("/ops/maintenance/stats").catch(() => null)) });
  },
  async gateway(_, __, api) {
    const studio = await apiGet("/status").then(v => v?.studio, () => null);
    api.draw({ studio, message: studio?.gatewayPort ? "The gateway address is in the table." : "AMC cannot read the gateway address now." });
  }
};
