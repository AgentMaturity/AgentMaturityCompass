// The shortcuts of AMC, once: frame.js asks what a key means, the box "Keyboard shortcuts" and Find show the same list.
//
// A key presses a control that stands on the page, or it opens a page. When the control is missing or switched off, nothing
// happens and the browser keeps the key. So roles, locks and waiting count here too. No entry says yes, signs, signs out or
// changes a rule: such a step needs the eyes of a person.
import { chosen } from "../choices.js";
import { show, shut } from "./boxes.js";
import { html } from "./html.js";
import { ico } from "./icons.js";
import { btn } from "./kit.js";
import { APPLE, ownKeys } from "./ownKeys.js";
import { macApp } from "./parts/account.js";

const page = () => document.body.dataset.page;
const one = (where) => () => document.querySelector(where);

/* ---- the list of chats ---- */

/** Without the lines of a search in what was said: they are no chats in this order. */
const chats = () => [...document.querySelectorAll(".c-list .c-open")].filter((chat) => !chat.closest("[hidden], .c-hit"));
const openOne = (all) => all.findIndex((chat) => chat.hasAttribute("aria-current"));
const beside = (step) => () => {
  const all = chats(), at = openOne(all);
  return at < 0 && step < 0 ? undefined : all[at + step];
};
/** The next chat in which something waits for the person. When there is none: the next one with an answer nobody has read. */
function waiting() {
  const all = chats(), at = openOne(all), round = [...all.slice(at + 1), ...all.slice(0, Math.max(at, 0))];
  return round.find((chat) => chat.hasAttribute("data-waiting")) ?? round.find((chat) => chat.querySelector(".c-dot"));
}

/* ---- the shortcuts ---- */

/** The folded steps above an answer (chat/workSeen.js, chat/workView.js). */
export const FOLDED_WORK = 'details.c-work[id^="c-unseen-"]';

/** The control of an act that has no button on the page. */
function made(act) {
  const button = document.createElement("button");
  button.dataset.act = act;
  return button;
}

/**
 * keys: "mod" is Cmd on a Mac and Ctrl elsewhere, "other" is the one of the two that is left, "alt" is Option on a Mac.
 * mac: other keys on a Mac. app: the menu of the Mac app has this action, with these keys, so the page leaves it alone.
 * The person can put other keys over these (ownKeys.js).
 * field: only while the person writes a message.
 * on: the page with its control, and `control` finds it there. to: a page to open. act: an act of the frame.
 */
export const KEYS = [
  { id: "find", title: "Find", keys: ["mod+k", "other+k"], act: "amc-find" },
  { id: "shortcuts", title: "Keyboard shortcuts", keys: ["mod+/"], act: "amc-keys", words: "keys hotkeys help", also: "keybindings hotkeys terminal-setup" },
  { id: "settings", title: "Settings", keys: ["mod+,"], to: "./settings", also: "config" },
  { id: "new-chat", title: "New chat", keys: ["mod+shift+o"], app: "mod+n", on: "chat", control: one('.c-list [data-act="new"]'), to: "./chat?chat=new",
    words: "start begin conversation ask", also: "clear reset" },
  { id: "stop", title: "Stop the answer", keys: ["escape"], on: "chat", control: one('main [data-act="stop"]'), words: "cancel interrupt" },
  { id: "copy-answer", title: "Copy the last answer", keys: ["mod+shift+c"], on: "chat",
    control: () => [...document.querySelectorAll('.c-foot [data-act="copy"]')].at(-1), words: "clipboard" },
  { id: "choose-ai", title: "Choose the AI", keys: ["mod+alt+i"], mac: ["mod+shift+i"], on: "chat", control: one('.c-bar [data-act="who"]'), words: "model switch change" },
  { id: "choose-thinking", title: "Choose how hard the AI thinks", keys: ["mod+alt+e"], mac: ["mod+shift+e"], on: "chat", control: one('.c-bar [data-act="tune"]'), words: "effort level reasoning settings" },
  { id: "next-way", title: "Next way of working, while you write", keys: ["shift+tab"], on: "chat", field: true, words: "plan read only mode ask",
    control: () => document.querySelector('.c-bar [data-act="way"]:enabled') && made("next-way") },
  { id: "find-words", title: "Find words in this chat", get keys() { return macApp() ? ["mod+f"] : []; }, on: "chat", control: () => document.querySelector(".c-turns") && made("find-words"), words: "search text" },
  // Plain Ctrl+O opens a file in the browsers of Windows and Linux.
  { id: "show-work", title: "Show or hide the steps of the last answer", keys: ["mod+alt+o"], mac: ["other+o"], on: "chat", words: "work details expand fold open close",
    control: () => document.querySelector(FOLDED_WORK) && made("show-work") },
  { id: "next-chat", title: "Next chat", keys: ["mod+shift+."], on: "chat", control: beside(1), words: "down" },
  { id: "chat-before", title: "Chat before", keys: ["mod+shift+,"], on: "chat", control: beside(-1), words: "previous up" },
  { id: "waiting-chat", title: "Next chat that waits for you", keys: ["mod+alt+a"], on: "chat", control: waiting, words: "approval request unread" },
  { id: "chat-list", title: "Show or hide the list of chats", keys: ["mod+b"], on: "chat", words: "sidebar column",
    control: () => document.querySelector(chosen("list.hidden") === true ? ".c-all" : '[data-act="hide-list"]') }
];
/** What AMC came with, without the keys that the person gave to another action. */
export const firstKeys = (entry) => (APPLE && entry.mac) || entry.keys;
export function keysOf(entry) {
  const own = ownKeys(), taken = Object.values(own);
  if (entry.id in own) return own[entry.id] ? [own[entry.id]] : [];
  return firstKeys(entry).filter((keys) => !taken.includes(keys));
}

/** Letters come from the key, because keyboards differ. Option changes the letter on a Mac, so there the place of the key counts. */
export function heard(event) {
  if (event.isComposing || event.keyCode === 229 || event.metaKey && event.ctrlKey) return "";
  if (!APPLE && event.getModifierState?.("AltGraph")) return ""; // a letter such as ą is being written
  const { code, shiftKey, altKey } = event;
  let key = event.key?.toLowerCase() ?? "";
  if (APPLE && altKey && /^Key[A-Z]$/.test(code)) key = code.at(-1).toLowerCase();
  if (shiftKey) key = { Period: ".", Comma: "," }[code] ?? key;
  const main = event.metaKey ? (APPLE ? "mod" : "other") : event.ctrlKey ? (APPLE ? "other" : "mod") : "";
  // Many keyboards have the slash above another sign, so it counts with Shift and without.
  return [main, altKey && "alt", shiftKey && key !== "/" && "shift", key].filter(Boolean).join("+");
}

/** Esc belongs to what a person works in. It counts for the chat only from the message field, or when nothing has the focus. */
const atRest = () => [document.body, document.getElementById("main"), document.getElementById("c-in"), null].includes(document.activeElement);

/** The control that this entry presses now. An act of the frame has none on the page, so it gets one. */
function controlFor({ act, on, control }) {
  if (act) {
    return made(act);
  }
  const found = on === page() ? control() : undefined;
  return found?.disabled ? undefined : found;
}
/** Where an entry leads from another page. On its own page the control counts and nothing else. */
const wayOf = ({ on, to }) => on === page() ? undefined : to;
export const works = (entry) => Boolean(controlFor(entry) ?? wayOf(entry));

/**
 * What a key press means. It answers with the control to press: frame.js gives that one to the function that a click uses, but
 * leaves the focus where it is.
 * @returns {HTMLElement | null}
 */
export function pressed(event) {
  const keys = heard(event), entry = keys && KEYS.find((some) => keysOf(some).includes(keys));
  if (!entry || (entry.app && macApp() && !ownKeys()[entry.id])) return null;
  const escape = keys === "escape";
  if (document.querySelector("dialog[open]")) {
    if (!escape) event.preventDefault(); // one box at a time, and Esc closes it
    return null;
  }
  if (escape && !atRest() || entry.field && document.activeElement?.id !== "c-in") return null;
  const control = controlFor(entry), to = wayOf(entry), field = escape && page() === entry.on && document.getElementById("c-in");
  if (!control && !to) {
    if (field && document.activeElement !== field) {
      event.preventDefault();
      field.focus();
    }
    return null;
  }
  event.preventDefault();
  if (event.repeat) return null; // a key that stays down presses once
  if (control) return control;
  if (to !== `./${page()}`) location.assign(to);
  return null;
}

/** For Find: the same press, by the name of the entry. */
export function run(id) {
  const entry = KEYS.find((some) => some.id === id), control = entry && controlFor(entry);
  if (!control && entry && wayOf(entry)) location.assign(entry.to);
  return control ?? null;
}

/* ---- what Enter does ---- */

/**
 * In the message field. "send", "other" (the other way once, while the AI works) or "": the key stays with the browser.
 * how: the setting keys.send. "short" sends a text without a line break.
 */
export function sends(event, text, how = "enter") {
  // 229: Safari marks the Enter that ends a composed word in this way only.
  if (event.key !== "Enter" || event.isComposing || event.keyCode === 229) return "";
  const { shiftKey } = event, main = event.metaKey || event.ctrlKey;
  if (how === "enter") return shiftKey ? "" : main ? "other" : "send";
  if (main) return shiftKey ? "other" : "send";
  return !shiftKey && how === "short" && !text.includes("\n") ? "send" : "";
}

/* ---- in words ---- */

const NAMES = { mod: APPLE ? "Cmd" : "Ctrl", other: APPLE ? "Ctrl" : "Windows", alt: APPLE ? "Option" : "Alt", shift: "Shift", escape: "Esc", tab: "Tab" };
const SPOKEN = { mod: APPLE ? "Meta" : "Control", other: APPLE ? "Control" : "Meta", alt: "Alt", shift: "Shift", escape: "Escape", tab: "Tab" };
const named = (keys, names) => keys.split("+").map((key) => names[key] ?? key.toUpperCase());
/** The keys to show, or "" when the action has none. */
const shownKeys = (entry) => ownKeys()[entry.id] || (macApp() && entry.app) || keysOf(entry)[0] || "";
const nameKeys = (keys) => keys ? named(keys, NAMES) : [];
export const entryOf = (id) => KEYS.find((some) => some.id === id);
export const inKeyWords = (keys) => nameKeys(keys).join("+");
/** "Cmd+/", for a line in a menu. */
export const keyWords = (id) => inKeyWords(shownKeys(entryOf(id)));
/** Under the message field, when Enter alone is not enough. */
export const sendWords = () => ["short", "mod"].includes(chosen("keys.send")) ? `${NAMES.mod}+Enter sends.` : "";
/** The keys that send, and the ones for the other way while the AI works (chat/waiting.js). */
export const sendNames = () => ["short", "mod"].includes(chosen("keys.send")) ? [`${NAMES.mod}+Enter`, `${NAMES.mod}+Shift+Enter`] : ["Enter", `${NAMES.mod}+Enter`];
/** For aria-keyshortcuts. */
const spokenKeys = (id) => keysOf(entryOf(id)).map((keys) => named(keys, SPOKEN).join("+")).join(" ");
const caps = (names) => html`<span class="k-caps">${names.map((name) => html`<kbd>${name}</kbd>`)}</span>`;
export const keyCaps = (id) => { const names = nameKeys(shownKeys(entryOf(id))); return names.length > 0 && caps(names); };
/** The button Find in the bar names its key, as short as it can. */
export function markFind(button = document.querySelector(".top .find")) {
  const keys = shownKeys(entryOf("find")), mark = button.querySelector("kbd");
  mark.textContent = APPLE ? named(keys, { mod: "⌘", other: "⌃", alt: "⌥", shift: "⇧" }).join("") : nameKeys(keys).join(" ");
  mark.hidden = !keys;
  if (keys) button.setAttribute("aria-keyshortcuts", spokenKeys("find")); else button.removeAttribute("aria-keyshortcuts");
}

/* ---- the box with all of them ---- */

const PLACES = { chat: "Chat", approvals: "Approvals" };
const row = ({ title, names, place }) => html`<li${place && place !== page() && html` class="off"`}><span>${title}${
  place && place !== page() && html`<small>On the page ${PLACES[place]}</small>`}</span>${names.length > 0 ? caps(names) : html`<span class="k-none">No key</span>`}</li>`;
const line = (entry) => ({ title: entry.title, names: nameKeys(shownKeys(entry)), place: entry.to ? undefined : entry.on });
const writing = (how = chosen("keys.send")) => [
  how === "short" && ["Send one line", "Enter"], ["short", "mod"].includes(how) ? ["Send the message", NAMES.mod, "Enter"] : ["Send the message", "Enter"],
  how === "mod" ? ["Start a new line", "Enter"] : ["Start a new line", "Shift", "Enter"], ["What this chat can do, in an empty message", "/"], ["A file of the folder", "@"], ["Your earlier questions, in an empty message", "↑"]
].filter(Boolean).map(([title, ...names]) => ({ title, names, place: "chat" }));
const DECIDING = [
  { title: "Next request, with Pro", names: ["J"], place: "approvals" },
  { title: "Request before, with Pro", names: ["K"], place: "approvals" }
];

export function openKeys() {
  const group = (title, lines) => html`<h3>${title}</h3><ul>${lines.map(row)}</ul>`;
  show(html`<h2 tabindex="-1">Keyboard shortcuts</h2>
    <div class="k-cols"><div>${group("Everywhere", KEYS.filter(({ to, act }) => to || act).map(line))}${group("In Approvals", DECIDING)}</div>
    <div>${group("In a chat", KEYS.filter(({ to, act }) => !to && !act).map(line))}${group("While you write", writing())}</div></div>
    <p>No shortcut says yes. A yes needs your eyes.</p>
    <div class="actions">${btn("Change shortcuts", { to: "./settings#keys.own" })}</div>
    <button type="button" class="icon-btn pop-x" data-act="amc-shut" aria-label="Close">${ico("close")}</button>`,
  { label: "Keyboard shortcuts", look: "ask shortcuts" });
  // On the settings page itself only the end of the address changes, so the box has to go.
  document.querySelector(".shortcuts .actions a").addEventListener("click", shut);
}
