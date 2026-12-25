// Several settings at once: for taking a change back, for a set and for a file. `showPlan` shows each change with a tick, and
// nothing counts before the person has pressed the button below them.
import { getCurrentUser, keepChoices } from "../api.js";
import { chosenHere } from "../choices.js";
import { quiet } from "../look/boxes.js";
import { html } from "../look/html.js";
import { ico } from "../look/icons.js";
import { btn } from "../look/kit.js";
import { table } from "../look/parts/table.js";
import { beganWith, rowsOf, valueWords } from "./rows.js";

export const settingAt = (api, id) => rowsOf(api.state).find((one) => one.id === id);
export const here = () => getCurrentUser()?.settings ? {} : chosenHere();
/** A field shows what AMC keeps. Without this, a new drawing would put back what was typed there. */
export const asKept = (field) => { if (field?.defaultValue !== undefined) field.value = field.defaultValue; };

/** Until the answer nothing else draws the page. */
export async function saving(api, save) {
  api.set({ saving: true });
  try { return await save(); } finally { api.set({ saving: false }); }
}

export const UNDO = btn("Undo", { act: "set-undo" });
export const beforeOf = (one) => ({ [one.id]: ["you", "workspace"].includes(one.from) ? one.value : null });
/** The names of these settings, for a sentence. */
export const namesOf = (api, ids) => {
  const titles = ids.map((id) => settingAt(api, id)?.title).filter(Boolean);
  return titles.length > 3 ? `${titles.length} settings` : titles.join(", ");
};

/** Changes several settings of the person. `words` says what happened. */
export async function changeSome(api, values, words) {
  const before = Object.assign({}, ...Object.keys(values).map((id) => beforeOf(settingAt(api, id))));
  const view = await saving(api, () => keepChoices(values));
  document.querySelectorAll("[data-setting]").forEach(asKept);
  api.draw({ ...(view && { view }), here: here(), before });
  api.toast(words, { button: UNDO });
}

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const short = (text) => text.length > 60 ? `${text.slice(0, 60)}…` : text;
/** What a value is in words, also for the ones that a person typed. */
export const words = (one, value) => valueWords({ ...one, value }) || short(Array.isArray(value) ? value.join(", ") : value && typeof value === "object"
  ? Object.entries(value).map(([name, text]) => `${name} = ${text}`).join(", ") : value) || "Nothing";

/** The changes that these values would make: only the ones that differ from now, and none that the organisation decides. */
export function planOf(api, values) {
  return Object.entries(values).flatMap(([id, value]) => {
    const one = settingAt(api, id), next = value ?? (one && beganWith(one));
    return !one || one.file || one.from === "organisation" || same(one.value, next) ? [] : [{ one, value, next }];
  });
}

export const tick = ({ one, next }, off) => html`<label class="s-tick"><input type="checkbox" name="take" value="${one.id}"${!off(one) && html` checked`}>
  <span>${one.title}${one.careful && !same(next, one.control.default) && html`<small>${one.asks ?? one.careful}</small>`}</span></label>`;

let open = null;
/**
 * @param {object} plan title, about: what it is. rows: from planOf. off: a rule for the ticks that start empty.
 *   left: [[name, why]] for what stays behind. done: the sentence when it is used. also: more to choose, inside the form
 */
export function showPlan(api, { title, about, rows, off = () => false, left = [], done, also, then }) {
  open = { rows, done, then };
  quiet(); // an older note would come into the box
  const stays = left.length > 0 && html`<details class="s-left"><summary>${left.length === 1 ? "One thing stays behind" : `${left.length} things stay behind`}</summary>${table(["What", "Why"], left)}</details>`;
  api.show(html`<h2 tabindex="-1">${title}</h2><p>${about}</p>
    <form data-act="plan-use">${rows.length > 0 ? table(["Setting", "Now", "Then"], rows.map((row) => [tick(row, off), words(row.one, row.one.value), words(row.one, row.next)]))
      : !also && html`<p class="s-none">Nothing would change. You have all of this already.</p>`}${also}${stays}
      <div class="actions">${(rows.length > 0 || also) && html`<button type="submit" class="btn go">Use what is ticked</button>`}${btn(rows.length > 0 || also ? "Change nothing" : "Close", { act: "amc-shut", quiet: true })}</div></form>
    <button type="button" class="icon-btn pop-x" data-act="amc-shut" aria-label="Close">${ico("close")}</button>`, { label: title, look: "ask s-plan" });
}

export const planActs = {
  async "plan-use"(_, form, api) {
    const taken = new Set([...form.querySelectorAll("[name=take]:checked")].map((box) => box.value));
    const { rows, done, then } = open, values = Object.fromEntries(rows.filter(({ one }) => taken.has(one.id)).map(({ one, value }) => [one.id, value]));
    const more = then?.(form);
    if (Object.keys(values).length === 0 && !more) return api.toast("Tick at least one line.");
    api.shut();
    if (more) await more();
    if (Object.keys(values).length > 0) await changeSome(api, values, done);
  }
};
