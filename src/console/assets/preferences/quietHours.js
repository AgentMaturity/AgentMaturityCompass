// The setting messages.quiet on the page: two times. No time in both fields means no quiet hours.
import { quiet as closeNote } from "../look/boxes.js";
import { html } from "../look/html.js";
import { btn } from "../look/kit.js";

export function quietFields({ value }, name, off) {
  const [from = "", to = ""] = String(value ?? "").split("-"), closed = off && html` disabled`;
  return html`<form class="s-quiet" data-act="set-quiet">
    <label>From <input type="time" id="${name}" name="from" value="${from}"${closed}></label>
    <label>to <input type="time" id="${name}-to" name="to" value="${to}"${closed}></label>
    ${!off && html`<button type="submit" class="btn">Save</button>`}</form>`;
}

/** @param {(api: object, id: string, value: string | null) => Promise<void>} change from change.js: keeps the setting and draws the page */
export const quietActs = (change) => ({
  "set-quiet"(_, form, api) {
    const { from, to } = form.elements, empty = [from, to].filter((field) => !field.value);
    // A field that is filled in halfway has no value, and says so.
    const halfway = [from, to].some((field) => field.validity.badInput);
    closeNote(); // it may still say what was wrong before
    if (empty.length === 2 && !halfway) return change(api, "messages.quiet", null);
    if (empty.length === 0 && from.value !== to.value) return change(api, "messages.quiet", `${from.value}-${to.value}`);
    api.toast(empty.length > 0 ? "Write a time such as 22:00 in both fields." : "Choose two different times.", { stay: true });
    return (empty[0] ?? to).focus();
  }
});
