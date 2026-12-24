// "Usual here": the settings that an owner suggests to everybody who works here (src/settings/startSettings.ts). They stand
// in a signed file of the workspace as a name and a word for each. A colleague sees them as a set like the ready ones, with
// every change and a tick, so they count for nobody who did not press.
import { html } from "../look/html.js";
import { ico } from "../look/icons.js";
import { btn } from "../look/kit.js";
import { table } from "../look/parts/table.js";
import { rowsOf } from "./rows.js";
import { tick, words } from "./several.js";

export const SUGGEST = "start.for-everybody";
/** All sets that this person can use. The one of the workspace comes first. */
export const setsOf = ({ view, kept }) => [...(kept?.start ? [kept.start] : []), ...view.sets];
/** The place of the suggestion, for an owner who can change it now. */
const mayChange = (s) => rowsOf(s).find(({ id, locked }) => id === SUGGEST && !locked);

/** What the owner changed and others can use. Words that a person writes stay with that person. */
const mine = (s) => rowsOf(s).filter(({ from, control }) => from === "you" && (["switch", "choice", "number"].includes(control.kind) || (control.kind === "list" && control.values)));
const asWords = (value) => typeof value === "boolean" ? value ? "on" : "off" : Array.isArray(value) ? value.join(",") : String(value);
export const suggested = (s, taken) => Object.fromEntries(mine(s).filter(({ id }) => taken.has(id)).map(({ id, value }) => [id, asWords(value)]));

export const suggestLines = (s) => mayChange(s) ? [{ title: "Suggest my settings to everybody here", find: "default start values team colleagues share workspace",
  text: s.kept.start ? "Everybody who works here finds them as the set Usual here." : "Everybody who works here then finds them as a set, sees each change, and decides.",
  control: html`<div class="s-two">${btn(s.kept.start ? "Suggest others" : "Choose the settings", { act: "sets-suggest" })}${s.kept.start && btn("Suggest nothing", { act: "set-suggest-none", quiet: true })}</div>` }] : [];

export function suggestBox(api) {
  const rows = mine(api.state);
  if (rows.length === 0) return api.toast("You changed no setting that others could use. Change the ones you want to suggest, then come back.", { stay: true });
  api.show(html`<h2 tabindex="-1">Suggest my settings to everybody here</h2>
    <p>AMC signs what is ticked${api.state.kept.start && ", in place of what you suggest now"}. Everybody who signs in here can read it. Nobody’s settings change before they press.</p>
    <form data-act="set-suggest">${table(["Setting", "Value"], rows.map((one) => [tick({ one, next: one.value }, () => Boolean(one.careful)), words(one, one.value)]))}
      <div class="actions"><button type="submit" class="btn go">Suggest what is ticked</button>${btn("Change nothing", { act: "amc-shut", quiet: true })}</div></form>
    <button type="button" class="icon-btn pop-x" data-act="amc-shut" aria-label="Close">${ico("close")}</button>`, { label: "Suggest my settings to everybody here", look: "ask s-plan" });
}
