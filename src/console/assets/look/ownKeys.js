// The keys that a person chose for an action, in the setting keys.own: { "new-chat": "mod+shift+y", "next-chat": "" }. An empty
// text means no key. "mod" is Cmd on a Mac and Ctrl elsewhere. keys.js puts them over what AMC came with.
//
// The same rule counts for the box that takes new keys and for what the terminal wrote: whyNot. What it refuses is not there.
import { chosen } from "../choices.js";

export const APPLE = /Mac|iPhone|iPad/.test(navigator.platform);
const MAIN = APPLE ? "Cmd" : "Ctrl";
const PARTS = ["mod", "alt", "shift"];

/** New window, close, reload, the address, the tabs, find, print, save, zoom: a page never sees most of these. */
const BROWSER = new Set(["w", "t", "n", "q", "r", "l", "h", "m", "p", "s", "f", "g", "0", "1", "2", "3", "4", "5", "6", "7", "8", "9", "-", "=",
  "shift+w", "shift+t", "shift+n", "shift+q", "shift+r", "shift+p", "shift+g"].map((keys) => `mod+${keys}`)
  .concat("alt+f4", "f1", "f3", "f5", "f6", "f7", "f10", "f11", "f12"));
const WRITING = new Set(["a", "c", "v", "x", "y", "z", "shift+v", "shift+z"].map((keys) => `mod+${keys}`));

/** Why these keys cannot belong to an action, in words for the person, or "". */
export function whyNot(keys) {
  const parts = keys.split("+"), key = parts.pop(), own = /^f\d{1,2}$/.test(key);
  if (parts.includes("other")) return `Take ${MAIN} instead. Then your choice works on every computer.`;
  if (!(own || [...key].length === 1 && key.trim()) || parts.some((part) => !PARTS.includes(part))) return "AMC cannot use these keys. Take a letter, a number or a sign.";
  if (BROWSER.has(keys)) return "Your browser keeps these keys for itself.";
  if (WRITING.has(keys)) return "You need these keys for writing.";
  // Option writes letters on a Mac, so there it is not enough.
  if (!own && !parts.includes("mod") && (APPLE || !parts.includes("alt"))) return `Add ${APPLE ? MAIN : "Ctrl or Alt"}, so that writing stays writing.`;
  return "";
}

/** In the order in which keys.js names a press. Many keyboards have the slash above another sign, so it goes without Shift. */
function inOrder(text) {
  const parts = text.toLowerCase().split("+").map((part) => part.trim()), key = parts.pop();
  const known = PARTS.filter((part) => parts.includes(part) && !(part === "shift" && key === "/"));
  return [...known, ...parts.filter((part) => !PARTS.includes(part)), key].join("+");
}

/** The usable ones, by the name of the action. */
export function ownKeys() {
  return Object.fromEntries(Object.entries(chosen("keys.own") ?? {}).map(([id, text]) => [id, text && inOrder(String(text))])
    .filter(([, keys]) => keys === "" || !whyNot(keys)));
}
