// Find words in the open chat. A browser finds them by itself with its own keys. The Mac app has no such menu, and there Cmd+F
// opens this field. The words are marked on the page only: nothing goes to AMC and nothing is kept.
import { html } from "../look/html.js";
import { ico } from "../look/icons.js";

const MOST = 2000; // marks
let wanted = "", at = 0, found = [];
const field = () => document.getElementById("c-here");

/** In the head of the chat, while `finding` is true. */
export const findField = ({ finding }) => finding && html`<div class="c-herebar" role="search"><input type="search" id="c-here" value="${wanted}" placeholder="Find in this chat" aria-label="Find in this chat" autocomplete="off" spellcheck="false">
  <span id="c-here-count" class="small" role="status"></span><button type="button" class="c-act" data-act="find-step" data-val="-1">Before</button><button type="button" class="c-act" data-act="find-step" data-val="1">Next</button>
  <button type="button" class="c-round" data-act="find-end" aria-label="Close the search in this chat">${ico("close", 20)}</button></div>`;

/** Where the words stand, in the order of the page. Not in buttons, and not in what only a screen reader says. */
function places(words) {
  const list = [], room = document.querySelector(".c-turns");
  if (!room || !words) return list;
  const walk = document.createTreeWalker(room, NodeFilter.SHOW_TEXT, (node) => node.parentElement.closest("button, .sr, [hidden], .c-foot, .c-change") ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT);
  while (walk.nextNode() && list.length < MOST) {
    const { currentNode: node } = walk, text = node.data.toLowerCase();
    if (text.length !== node.data.length) continue; // a letter that grows in small letters would move the mark
    for (let from = text.indexOf(words); from >= 0; from = text.indexOf(words, from + words.length)) {
      const range = new Range();
      range.setStart(node, from);
      range.setEnd(node, from + words.length);
      list.push(range);
    }
  }
  return list;
}

function mark(go) {
  const marks = globalThis.CSS?.highlights, count = document.getElementById("c-here-count");
  found = field() ? places(wanted.trim().toLowerCase()) : [];
  at = found.length ? (at % found.length + found.length) % found.length : 0;
  const here = found[at];
  if (marks) {
    marks.set("c-find", new Highlight(...found));
    marks.set("c-find-now", new Highlight(...(here ? [here] : [])));
  }
  if (count) count.textContent = !wanted.trim() ? "" : found.length ? `${at + 1} of ${found.length}` : "Not in this chat";
  if (!go || !here) return;
  for (let fold = here.startContainer.parentElement.closest("details:not([open])"); fold; fold = fold.parentElement.closest("details:not([open])")) fold.open = true;
  here.startContainer.parentElement.scrollIntoView({ block: "center" });
}
/** After every drawing: the page is new, and so are the places. */
export const findAgain = () => { if (field()) mark(false); };

export function startFind(signal) {
  document.addEventListener("input", ({ target }) => {
    if (target !== field()) return;
    wanted = target.value;
    at = 0;
    mark(true);
  }, { signal });
  document.addEventListener("keydown", (event) => {
    if (event.target !== field() || event.isComposing || !["Enter", "Escape"].includes(event.key)) return;
    event.preventDefault();
    if (event.key === "Escape") return document.querySelector('[data-act="find-end"]').click();
    at += event.shiftKey ? -1 : 1;
    mark(true);
  }, { signal });
}

export const findActs = {
  "find-words"(_, __, api) {
    api.shut();
    api.draw({ finding: true });
    field()?.focus();
    field()?.select();
  },
  "find-step": (step) => { at += Number(step); mark(true); },
  "find-end"(_, __, api) {
    wanted = "";
    api.draw({ finding: false });
    mark(false);
    document.getElementById("c-in")?.focus();
  }
};
