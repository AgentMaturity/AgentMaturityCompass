// The shared parts of the new look. Pages are built from these, so one change reaches all of them. Every part returns a
// result of `html`: the words you give it are escaped.
import { html } from "./html.js";
import { ico } from "./icons.js";

/**
 * Where a link may lead: a page of this console ("./evidence?id=7") or an http address. Anything else throws, so an
 * address that came as data can never run as a script or leave through a side door.
 */
export function address(to) {
  if (typeof to === "string" && /^(?:\.\/[\w-]+(?:\.html)?(?:[?#].*)?|https?:\/\/.+)$/i.test(to)) return to;
  throw new TypeError(`A link cannot lead to ${JSON.stringify(to)}. Use "./page" or an http address.`);
}

/** data-act and data-val: what the press does (`acts` of the page, see frame.js), and for which thing. */
const does = (act, val) => html`${act && html` data-act="${act}"`}${val !== undefined && html` data-val="${val}"`}`;

/**
 * A button. `to` opens a page, `act` runs an act of the page. `go` is the one green button of a page: the next step.
 * @param {string} label
 * @param {{ to?: string, act?: string, val?: string | number, go?: boolean, quiet?: boolean, icon?: string, cls?: string, off?: boolean, busy?: boolean }} options
 *   off: it stands there and cannot be pressed yet
 */
export function btn(label, { to, act, val, go, quiet, icon, cls, off, busy } = {}) {
  const look = ["btn", go && "go", quiet && "quiet", cls].filter(Boolean).join(" ");
  const inside = html`${icon && ico(icon, 20)}<span>${label}</span>`;
  return to ? html`<a class="${look}" href="${address(to)}">${inside}</a>`
    : html`<button type="button" class="${look}"${does(act, val)}${busy && html` aria-busy="true"`}${(busy || off) && html` disabled`}>${inside}</button>`;
}

/** One choice out of a few: `options` is [[value, words]]. A press runs `act` with the value. */
export function seg(act, chosen, options, label) {
  return html`<div class="seg" role="group" aria-label="${label}">${options.map(([value, words]) =>
    html`<button type="button"${does(act, value)} aria-pressed="${String(value === chosen)}">${words}</button>`)}</div>`;
}

/**
 * One line in a menu: an icon, a name, and one more sentence when it helps.
 * @param {string} icon
 * @param {string} name
 * @param {{ to?: string, act?: string, val?: string | number, text?: string, cls?: string, on?: boolean, off?: boolean }} options
 *   on: one choice out of several, and whether it is the chosen one. off: it stands there and cannot be pressed
 */
export function line(icon, name, { to, act, val, text, cls, on, off } = {}) {
  const look = cls && html` class="${cls}"`;
  const inside = html`${ico(icon)}<span><strong>${name}</strong>${text && html`<small>${text}</small>`}</span>${on && ico("check", 20)}`;
  return to ? html`<a href="${address(to)}"${look}>${inside}</a>`
    : html`<button type="button"${look}${does(act, val)}${on !== undefined && html` aria-pressed="${String(on)}"`}${
      off && html` disabled`}>${inside}</button>`;
}

/** Up to two letters for a person: the first and the last part of the name. */
export function initials(name) {
  const parts = String(name ?? "").split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  const ends = parts.length > 1 ? [parts[0], parts.at(-1)] : parts;
  return ends.map((part) => [...part][0].toUpperCase()).join("");
}

/** How a person chose to be shown. Only for the pages of that person: in lists, in approvals and in records the name for signing in stays. */
export function shownAs(me) {
  const own = me?.settings ?? {}, name = own["account.shown-name"]?.trim() || undefined, colour = own["account.colour"];
  return { name, letters: own["account.letters"]?.trim() || (name && initials(name)), colour: colour === "name" ? undefined : colour };
}

/** A person: initials on a quiet tint that is always the same for one name. Without a name, a drawing of a person. */
export function face(name, size = 40, { letters = initials(name), colour } = {}) {
  const tint = colour ? `var(--face-${colour})` : [...String(name ?? "")].reduce((sum, letter) => (sum * 31 + letter.codePointAt(0)) % 360, 150);
  return html`<span class="face" style="--h:${tint};--sz:${size}px" aria-hidden="true">${letters || ico("person", size * 0.56)}</span>`;
}

/** Use a null label when the command itself is the next step, including in Simple. */
export function cmd(command, label) {
  return html`<div class="${label === null ? "cmd" : "cmd pro"}"><code>${command}</code>${label !== null && html`<span class="tiny">${label}</span>`}<button type="button" class="icon-btn"
    data-act="amc-copy" data-val="${command}" aria-label="Copy the command">${ico("copy", 18)}</button></div>`;
}
