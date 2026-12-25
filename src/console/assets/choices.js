// What the person chose in AMC's settings (docs/SETTINGS.md), for the pages. An account keeps its choices on the server,
// and the answer to "who is signed in" brings them (api.js). This browser keeps a copy, so that the next page looks right
// before its first answer. Without an account the copy is all there is.
//
//   chosen("keys.send")          the choice, or undefined when the person has what AMC came with
//   useChoices({ id: value })    on this page and in this browser. null goes back to what AMC came with
//   adoptChoices(settings)       the choices of the account take the place of the copy
//
// A setting of the look needs no code here: look.text becomes data-look-text on the root element, for the style sheets.
// pageTransition.js reads the same copy before the first paint.
import { store } from "./shell.js";

/** These four have a key of their own. */
const OWN_KEYS = { "look.theme": "amc-theme", "look.depth": "amc-depth", "look.glass": "amc-glass", "look.motion": "amc-motion" };
const THE_REST = "amc-settings";
const SWITCHES = { on: true, off: false };

function kept(key) {
  try { return localStorage.getItem(key); } catch { return null; } // no storage in this window: the choices hold for this page
}

function readCopy() {
  let rest = {};
  try { rest = JSON.parse(kept(THE_REST) ?? "{}"); } catch { /* not ours: as if there was nothing */ }
  const own = Object.entries(OWN_KEYS).flatMap(([id, key]) => { const word = kept(key); return word === null ? [] : [[id, SWITCHES[word] ?? word]]; });
  return { ...(rest && typeof rest === "object" && !Array.isArray(rest) && rest), ...Object.fromEntries(own) };
}

let copy;
// Another window of AMC changed a choice: read it again when somebody asks.
globalThis.addEventListener?.("storage", ({ key }) => { if (key === THE_REST || key === null) copy = undefined; });
export const chosenHere = () => copy ??= Object.freeze(readCopy());
export const chosen = (id) => chosenHere()[id];

function mark(id, value) {
  const root = document.documentElement;
  if (id === "look.theme") globalThis.amcUseTheme?.(value ?? "auto");
  else if (id === "look.depth") root.dataset.depth = value === "pro" ? "pro" : "simple";
  else if (id === "look.glass") root.toggleAttribute("data-solid", value === false);
  else if (id === "look.motion") root.toggleAttribute("data-calm", value === false);
  else if (id.startsWith("look.") && value === null) root.removeAttribute(`data-${id.replaceAll(".", "-")}`);
  else if (id.startsWith("look.")) root.setAttribute(`data-${id.replaceAll(".", "-")}`, String(value));
  if (id === "look.text-size" || id === "look.contrast") globalThis.amcUseSize?.();
  if (id === "look.own-letters") globalThis.amcUseLetters?.();
}

export function useChoices(values) {
  // How somebody is shown belongs to the account. Kept here, it would greet the next person who signs in with this browser.
  const next = Object.fromEntries(Object.entries({ ...chosenHere(), ...values }).filter(([id, value]) => value !== null && !id.startsWith("account.")));
  copy = Object.freeze(next);
  for (const [id, value] of Object.entries(values)) {
    if (id in OWN_KEYS) store(OWN_KEYS[id], value === null ? null : { true: "on", false: "off" }[value] ?? value);
    mark(id, value);
  }
  const rest = Object.fromEntries(Object.entries(next).filter(([id]) => !(id in OWN_KEYS)));
  store(THE_REST, Object.keys(rest).length ? JSON.stringify(rest) : null);
}

export function adoptChoices(settings) {
  const gone = Object.keys(chosenHere()).filter((id) => !(id in settings)).map((id) => [id, null]);
  useChoices({ ...Object.fromEntries(gone), ...settings });
}
