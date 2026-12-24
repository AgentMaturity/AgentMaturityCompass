// Find: every page of AMC in one box. Without words it shows all of them by section, which is also "All tools".
import { say, show } from "./boxes.js";
import { coverLine } from "./cover.js";
import { fill, html } from "./html.js";
import { ico } from "./icons.js";
import { address } from "./kit.js";
import { sections } from "./places.js";

const MOST = 8;
const wordsOf = (text) => String(text ?? "").toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);

/** The pages that have every typed word at the start of one of their own words. A match in the name comes first. */
export function search(typed, pages, limit = MOST) {
  const wanted = wordsOf(typed);
  const has = (text) => { const own = wordsOf(text); return wanted.every((word) => own.some((mine) => mine.startsWith(word))); };
  const hits = pages.filter((page) => has(`${page.name} ${page.text ?? ""} ${page.words ?? ""}`));
  return [...hits.filter((page) => has(page.name)), ...hits.filter((page) => !has(page.name))].slice(0, limit);
}

/** What a person can do from here, beside the pages. A press runs an act of the frame. */
function doing() {
  const [name, { act, text }] = coverLine();
  return { name, act, text, icon: "eye", words: "cover hide names share screen call private uncover" };
}
const row = (page) => page.act ? html`<button type="button" role="option" aria-selected="false" tabindex="-1" id="hit-${page.act}" data-act="${page.act}">${
  ico(page.icon)}<span><strong>${page.name}</strong><small>${page.text}</small></span></button>` : html`<a role="option" aria-selected="false" tabindex="-1" id="hit-${page.to.slice(2)}" href="${address(page.to)}">${
  ico(page.icon)}<span><strong>${page.name}</strong>${page.text && html`<small>${page.text}</small>`}</span></a>`;
const group = ([title, pages]) => html`<div role="group" aria-label="${title}"><p aria-hidden="true">${title}</p>${pages.map(row)}</div>`;

/** `typing`: the person wants to write at once. Without it a phone keeps its keyboard down and shows the whole list. */
export function openFind({ typing = true } = {}) {
  const all = [...sections(), ["On this screen", [doing()]]];
  const pages = all.flatMap(([, own]) => own);
  show(html`<label class="find-in">${ico("search", 24)}<input id="find-in" type="text" role="combobox" enterkeyhint="go" autocomplete="off"
      autocapitalize="off" spellcheck="false" aria-label="Find a page" aria-expanded="true" aria-controls="found" aria-autocomplete="list"
      placeholder="What do you want to do or find?" ${typing && html`autofocus`}></label>
    <div id="found" class="found" role="listbox" aria-label="Pages"${!typing && html` tabindex="-1" autofocus`}></div>
    <p class="found-none" hidden></p>`, { label: typing ? "Find" : "All tools", look: "finder" });
  const field = document.getElementById("find-in");
  const refresh = () => list(field, all, pages);
  field.addEventListener("input", refresh);
  field.addEventListener("keydown", steer);
  refresh();
}

let tell = 0;
/** Draws what fits the typed words, marks the first hit, and says how many there are when the person stops typing. */
function list(field, all, pages) {
  const typed = field.value.trim();
  const hits = typed ? search(typed, pages) : pages;
  const [found, none] = [document.getElementById("found"), document.querySelector(".found-none")];
  fill(found, html`${typed ? hits.map(row) : all.map(group)}`);
  found.scrollTop = 0;
  found.hidden = !hits.length;
  none.hidden = Boolean(hits.length);
  none.textContent = `No page of AMC has the words “${typed}”. Try one word, such as “people”, “rules” or “score”.`;
  field.setAttribute("aria-expanded", String(Boolean(hits.length)));
  mark(field, typed ? found.querySelector("[role=option]") : undefined);
  clearTimeout(tell);
  if (typed) tell = setTimeout(() => say(hits.length ? `${hits.length} found. First: ${hits[0].name}` : none.textContent), 500);
}

/** The arrows walk through the list and Enter opens what is marked, while the caret stays in the field. */
function mark(field, option) {
  for (const old of document.querySelectorAll("#found [aria-selected=true]")) old.setAttribute("aria-selected", "false");
  option?.setAttribute("aria-selected", "true");
  option?.scrollIntoView({ block: "nearest" });
  if (option) field.setAttribute("aria-activedescendant", option.id);
  else field.removeAttribute("aria-activedescendant");
}
function steer(event) {
  const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
  const options = [...document.querySelectorAll("#found [role=option]")];
  const now = options.findIndex((option) => option.getAttribute("aria-selected") === "true");
  if (event.key === "Enter" && !event.isComposing) {
    event.preventDefault();
    options[now]?.click();
  }
  if (!step || !options.length) return;
  event.preventDefault();
  mark(event.target, options.at((now < 0 && step < 0 ? 0 : now) + step) ?? options[0]);
}
