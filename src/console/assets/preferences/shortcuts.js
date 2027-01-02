// The setting keys.own on the page: every action with its keys, other keys for it, or none. The box takes the next press.
import { chosen } from "../choices.js";
import { show, shut } from "../look/boxes.js";
import { fill, html } from "../look/html.js";
import { ico } from "../look/icons.js";
import { KEYS, entryOf, firstKeys, heard, inKeyWords, keyCaps, keysOf, markFind } from "../look/keys.js";
import { btn } from "../look/kit.js";
import { ownKeys, whyNot } from "../look/ownKeys.js";
import { plainErrorText } from "../plainError.js";

const userOf = (keys, id) => KEYS.find((entry) => entry.id !== id && keysOf(entry).includes(keys));
const button = (label, act, { id, title }) => html`<button type="button" class="s-back" data-act="${act}" data-val="${id}" aria-label="${label}: ${title}">${label}</button>`;

/** What stands where an action has no key: another one may have taken it. */
function without(entry) {
  const other = userOf(firstKeys(entry)[0], entry.id);
  return html`<small>No key.${other && ` “${other.title}” has ${inKeyWords(firstKeys(entry)[0])} now.`}</small>`;
}

export function shortcutList(_, name, off) {
  const own = ownKeys();
  return html`<ul class="s-keys" id="${name}" tabindex="-1" aria-labelledby="${name}-title">${KEYS.map((entry) => html`<li>
    <span><strong>${entry.title}</strong> <code>${entry.id}</code></span>${keyCaps(entry.id) || without(entry)}
    ${!off && html`<span class="s-keydo">${button("Change", "key-change", entry)}${keysOf(entry).length > 0 && button("Remove", "key-none", entry)}${
      entry.id in own && button("Put back", "key-back", entry)}</span>`}</li>`)}</ul>`;
}

const NO_KEY_YET = ["Shift", "Control", "Alt", "AltGraph", "Meta", "CapsLock", "Fn"];

/** Waits for the next press. Tab and Esc keep their work, so the keyboard alone leads out again. */
function listen(api, entry, give) {
  const field = document.getElementById("key-next"), said = document.getElementById("key-said"), acts = document.getElementById("key-acts");
  field.addEventListener("keydown", (event) => {
    if (["Tab", "Escape", ...NO_KEY_YET].includes(event.key)) return;
    event.preventDefault();
    if (event.repeat) return;
    const keys = heard(event), no = whyNot(keys), other = !no && userOf(keys, entry.id);
    field.value = no ? "" : inKeyWords(keys);
    said.textContent = no || (other ? `Already used by “${other.title}”.` : "");
    fill(acts, html`${other && btn("Use it here", { act: "key-take", val: `${entry.id}=${keys}` })}`);
    if (!no && !other) give(api, entry, keys).catch((error) => api.toast(plainErrorText(error), { stay: true }));
  });
}

function openBox(api, entry, give) {
  show(html`<h2 tabindex="-1">New keys for “${entry.title}”</h2><p>Press the keys together. Esc leaves everything as it is.</p>
    <input id="key-next" class="s-keynext" type="text" readonly autofocus autocomplete="off" aria-label="New keys for ${entry.title}" aria-describedby="key-said" placeholder="Waiting for your keys">
    <p id="key-said" role="status"></p><div class="actions" id="key-acts"></div>
    <button type="button" class="icon-btn pop-x" data-act="amc-shut" aria-label="Close">${ico("close")}</button>`, { label: `New keys for ${entry.title}`, look: "ask" });
  listen(api, entry, give);
}

/** @param {(api: object, id: string, value: object | null) => Promise<void>} change from change.js: keeps the setting and draws the page */
export function shortcutActs(change) {
  /** Keeps what else stands in the setting, also a name that only another AMC knows. */
  const save = async (api, { id, title }, patch, words) => {
    const next = Object.fromEntries(Object.entries({ ...chosen("keys.own"), ...patch }).filter(([, keys]) => keys !== undefined));
    await change(api, "keys.own", Object.keys(next).length > 0 ? next : null);
    markFind();
    shut();
    api.say(`${title}: ${words ?? (inKeyWords(keysOf(entryOf(id))[0]) || "no key")}.`);
    document.querySelector(`[data-act="key-change"][data-val="${id}"]`)?.focus({ preventScroll: true });
  };
  const give = (api, entry, keys) => {
    const other = Object.entries(ownKeys()).find(([id, own]) => id !== entry.id && own === keys);
    return save(api, entry, { [entry.id]: firstKeys(entry).includes(keys) ? undefined : keys, ...(other && { [other[0]]: "" }) });
  };
  return {
    "key-change": (id, _, api) => openBox(api, entryOf(id), give),
    "key-take": (named, _, api) => give(api, entryOf(named.split("=", 1)[0]), named.slice(named.indexOf("=") + 1)),
    "key-none": (id, _, api) => save(api, entryOf(id), { [id]: "" }),
    "key-back": (id, _, api) => save(api, entryOf(id), { [id]: undefined })
  };
}
