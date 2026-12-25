// "I am showing my screen": for an hour the pages show no name of the person, no mail address, no name of the workspace
// and no home folder. coverRule.js knows what is covered and which writes still pass, api.js refuses the others.
//
// An observer looks at every text that comes into the page before the browser paints it. The true text is kept beside it
// and comes back at the end. A field is covered as a whole and its value never changes, so nothing covered can be saved.
// Names for a screen reader (aria-label, .sr) stay, because nobody sees them.
import { ask, quiet, shut, toast } from "./boxes.js";
import { COVER_KEY, coveredUntil, hide, keepCover, learnNames } from "./coverRule.js";
import { clock } from "./dates.js";
import { fill, html } from "./html.js";
import { ico } from "./icons.js";
import { btn } from "./kit.js";
import { workspaceName } from "./places.js";

const ATTRIBUTES = ["title", "placeholder"], TEXT = "";
const LEFT = "script, style, noscript, textarea, .sr";
/** Node → { "" for its text, or an attribute: { was, shown } }. Only what is covered now stands here. */
const kept = new Map();
let on = false, ends = 0, frame = 0, seen = new WeakMap();

/* ---- texts ---- */

function put(node, key, now, write) {
  const parts = kept.get(node), old = parts?.[key];
  if (now === null || old?.shown === now) return;
  // A text that grows, as an answer does, keeps its covered beginning.
  const was = old && key === TEXT && now.startsWith(old.shown) ? old.was + now.slice(old.shown.length) : now, shown = hide(was);
  if (shown !== was) kept.set(node, { ...parts, [key]: { was, shown } });
  else if (old) delete parts[key];
  if (shown !== now) write(shown);
}

function coverText(node) {
  const parent = node.parentElement;
  if (!parent || parent.closest(LEFT)) return;
  // The words of a choice are also what it sends, as long as it has no value of its own.
  if (parent.tagName === "OPTION" && !parent.hasAttribute("value") && hide(node.data) !== node.data) parent.setAttribute("value", parent.text);
  put(node, TEXT, node.data, (text) => { node.data = text; });
}
const coverAttribute = (element, name) => put(element, name, element.getAttribute(name), (text) => element.setAttribute(name, text));

function coverAll(top) {
  if (top.nodeType === Node.TEXT_NODE) return coverText(top);
  if (top.nodeType !== Node.ELEMENT_NODE) return;
  const walk = document.createTreeWalker(top, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
  for (let node = top; node; node = walk.nextNode()) {
    if (node.nodeType === Node.TEXT_NODE) coverText(node);
    else for (const name of ATTRIBUTES) coverAttribute(node, name);
  }
}

function look(records) {
  for (const { type, target, addedNodes, attributeName } of records) {
    if (type === "characterData") coverText(target);
    else if (type === "attributes") coverAttribute(target, attributeName);
    else addedNodes.forEach(coverAll);
  }
  watcher.takeRecords(); // these are the changes made here
}
let watcher;

/** A page can set a value without a sign, so the fields are looked at before every picture. */
function coverFields() {
  for (const field of document.querySelectorAll("input, textarea")) {
    if (seen.get(field) === field.value) continue;
    seen.set(field, field.value);
    field.toggleAttribute("data-cover", hide(field.value) !== field.value);
  }
  frame = requestAnimationFrame(coverFields);
}

/* ---- the start and the end ---- */

function begin() {
  const root = document.documentElement;
  watcher ??= new MutationObserver(look);
  on = true;
  root.dataset.covered = "";
  watcher.observe(root, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ATTRIBUTES });
  coverAll(root);
  watcher.takeRecords();
  cancelAnimationFrame(frame);
  coverFields();
}

function end() {
  look(watcher.takeRecords());
  watcher.disconnect();
  cancelAnimationFrame(frame);
  for (const [node, parts] of kept) {
    for (const [name, { was }] of Object.entries(parts)) if (name === TEXT) node.data = was; else node.setAttribute(name, was);
  }
  kept.clear();
  seen = new WeakMap();
  for (const field of document.querySelectorAll("[data-cover]")) field.removeAttribute("data-cover");
  delete document.documentElement.dataset.covered; // last, so that no yes goes out while something is still covered
  on = false;
}

const until = () => `Names are covered until ${clock(ends)}`;
/** In the place of the name of the workspace. */
function sign() {
  const place = document.getElementById("cover-sign");
  if (!place) return;
  place.hidden = !on;
  place.setAttribute("aria-label", `${until()}. Uncover them`);
  if (on) fill(place, html`${ico("eye", 18)}<span>${until()}</span>`);
}

let timer = 0;
/** Brings this page in step with this browser: another tab began or ended it, or the hour is over. */
function follow() {
  const next = coveredUntil(), over = on && !next && ends <= Date.now();
  if (next && !on) begin();
  if (!next && on) end();
  ends = next;
  clearTimeout(timer);
  if (next) timer = setTimeout(follow, next - Date.now() + 50);
  sign();
  if (over) toast("The hour is over. Your names are shown again.", { stay: true });
}

/** Called by frame.js: once before the bars are drawn, and again when they stand there. */
export function startCover() {
  if (document.getElementById("cover-sign")) return sign();
  learnNames(null, spaceName());
  follow();
  addEventListener("storage", ({ key }) => { if (key === COVER_KEY || key === null) follow(); });
  document.addEventListener("visibilitychange", follow);
  // After the words of the page itself, so that the button stands there. A page that asks by itself gets no note.
  addEventListener("amc-covered", () => navigator.userActivation?.isActive !== false && setTimeout(() => toast("Names are covered now. Uncover them first.",
    { stay: true, button: btn("Uncover", { act: "amc-uncover" }) })));
}
const spaceName = () => (workspaceName() === "Local workspace" ? "" : workspaceName());

/** Who is signed in, as soon as the page knows it and before it draws anything about them. */
export function coverPerson(me) {
  learnNames(me, spaceName());
  if (!on) return;
  end();
  begin();
}

/** The line in the menu of the person and in Find: its words, and what a press does. */
export const coverLine = () => (on ? ["Uncover names", { act: "amc-uncover", text: until() }]
  : ["I am showing my screen", { act: "amc-cover", text: "Covers your names for an hour" }]);

export const coverActs = {
  "amc-cover": () => {
    if (!keepCover(true)) throw new Error("This window keeps nothing, so AMC cannot cover names here.");
    follow();
    ask(until(), html`The pages do not show your name, mail addresses, the name of the workspace or your home folder. No question can be answered until you uncover them.</p>
      <p><strong>Look before you share.</strong> Names of other people, pictures, files that you open, the address line, the pages about traces, the terminal and other programs are not covered.`,
    html`${btn("Close", { act: "amc-shut", go: true })}${btn("Uncover names", { act: "amc-uncover", quiet: true })}`);
  },
  "amc-uncover": () => {
    if (!keepCover(false)) throw new Error("This window did not let AMC end it. Close the window and open AMC again.");
    follow();
    quiet();
    // Only its own box closes. A question that stands open can be answered now.
    if (document.getElementById("pop").className === "ask" && document.querySelector("#pop .pop-in [data-act=amc-uncover]")) shut();
  }
};
