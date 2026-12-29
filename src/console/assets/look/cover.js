// "I am showing my screen": for an hour the pages show no name of the person, no mail address, no name of the workspace,
// no home folder and no name of a chat or a project. coverRule.js knows what is covered and which writes still pass,
// api.js refuses the others.
//
// The name of a chat is often its first question, so the name of a patient can stand in it. AMC cannot know such a name.
// So a page writes data-named on the element with the name of a chat or a project, and all of its words are covered.
//
// An observer looks at every text that comes into the page before the browser paints it. The true text is kept beside it
// and comes back at the end. A field is covered as a whole and its value never changes, so nothing covered can be saved.
// Names for a screen reader (aria-label, .sr) stay, because nobody sees them.
import { ask, quiet, shut, toast } from "./boxes.js";
import { COVER_KEY, coveredUntil, hide, keepCover, learnNames, NAME } from "./coverRule.js";
import { clock } from "./dates.js";
import { fill, html } from "./html.js";
import { ico } from "./icons.js";
import { btn } from "./kit.js";
import { workspaceName } from "./places.js";

const ATTRIBUTES = ["title", "placeholder"], TEXT = "";
const LEFT = "script, style, noscript, textarea, .sr", NAMED = "[data-named]";
/** Node → { "" for its text, or an attribute: { was, shown } }. Only what is covered now stands here. */
const kept = new Map();
let on = false, ends = 0, frame = 0, seen = new WeakMap();

/* ---- texts ---- */

const covered = (element, words) => (words.trim() && element.closest(NAMED) ? NAME : hide(words));

function put(node, element, key, now, write) {
  const parts = kept.get(node), old = parts?.[key];
  if (now === null || old?.shown === now) return;
  // A text that grows, as an answer does, keeps its covered beginning.
  const was = old && key === TEXT && now.startsWith(old.shown) ? old.was + now.slice(old.shown.length) : now, shown = covered(element, was);
  if (shown !== was) kept.set(node, { ...parts, [key]: { was, shown } });
  else if (old) delete parts[key];
  if (shown !== now) write(shown);
}

function coverText(node) {
  const parent = node.parentElement;
  if (!parent || parent.closest(LEFT)) return;
  // The words of a choice are also what it sends, as long as it has no value of its own.
  if (parent.tagName === "OPTION" && !parent.hasAttribute("value") && hide(node.data) !== node.data) parent.setAttribute("value", parent.text);
  put(node, parent, TEXT, node.data, (text) => { node.data = text; });
}
const coverAttribute = (element, name) => put(element, element, name, element.getAttribute(name), (text) => element.setAttribute(name, text));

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
/** Covers at once what has just come into the page, for whoever reads it before the browser paints it. */
export const coverNow = () => { if (on) look(watcher.takeRecords()); };

/** The words of an element as they are without the cover. A search in a list looks in them. */
export function trueWords(element) {
  const walk = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
  let words = "";
  while (walk.nextNode()) words += kept.get(walk.currentNode)?.[TEXT]?.was ?? walk.currentNode.data;
  return words;
}

/** A page can set a value without a sign, so the fields are looked at before every picture. */
function coverFields() {
  for (const field of document.querySelectorAll("input, textarea")) {
    if (seen.get(field) === field.value) continue;
    seen.set(field, field.value);
    field.toggleAttribute("data-cover", covered(field, field.value) !== field.value);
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
  const next = coveredUntil(), was = on, over = on && !next && ends <= Date.now();
  if (next && !on) begin();
  if (!next && on) end();
  if (on !== was) dispatchEvent(new Event("amc-cover-changed")); // the title of the window follows (notices.js)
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
  addEventListener("amc-names", again);
  // After the words of the page itself, so that the button stands there. A page that asks by itself gets no note.
  addEventListener("amc-covered", () => navigator.userActivation?.isActive !== false && setTimeout(() => toast("Names are covered now. Uncover them first.",
    { stay: true, button: btn("Uncover", { act: "amc-uncover" }) })));
}
const spaceName = () => (workspaceName() === "Local workspace" ? "" : workspaceName());

/** Covers the page anew, because more names are known now. */
function again() {
  if (!on) return;
  end();
  begin();
}

/** Who is signed in, as soon as the page knows it and before it draws anything about them. */
export function coverPerson(me) {
  learnNames(me, spaceName());
  again();
}

/** The line in the menu of the person and in Find: its words, and what a press does. */
export const coverLine = () => (on ? ["Uncover names", { act: "amc-uncover", text: until() }]
  : ["I am showing my screen", { act: "amc-cover", text: "Covers your names for an hour" }]);

export const coverActs = {
  "amc-cover": () => {
    if (!keepCover(true)) throw new Error("This window keeps nothing, so AMC cannot cover names here.");
    follow();
    ask(until(), html`<strong>Covered:</strong> your name, mail addresses, your home folder, and the names of your chats, your projects and the workspace.</p>
      <p><strong>Not covered:</strong> what stands in an open chat, files, pictures, and the names of agents and other people. The address line, the pages about traces, the terminal and other programs are not covered either.</p>
      <p>Look at the page before you share it. No question can be answered until you uncover the names.`,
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
