// Find: things to do, chats, settings and every page of AMC in one box. Without words it shows all pages by section, which is
// also "All tools". findMore.js knows everything that is not a page.
import { say, show, shut } from "./boxes.js";
import { isCovered } from "./coverRule.js";
import { actions, lookInside, readMore } from "./findMore.js";
import { fill, html } from "./html.js";
import { ico } from "./icons.js";
import { address } from "./kit.js";
import { isCalled, withOtherNames } from "./otherNames.js";
import { sections } from "./places.js";
import { SURFACES } from "../chat/surfaces/words.js";

const MOST = 8, OF_A_KIND = 3; // so many chats or settings that the pages keep some room
const wordsOf = (text) => String(text ?? "").toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
/** They say nothing about what somebody looks for: "test my agent". */
const LITTLE = new Set(["a", "an", "the", "my", "it", "to", "of", "for", "how", "what", "where", "when", "why", "which", "do", "does", "i", "is", "are", "can", "this", "me", "you", "and", "or", "with", "will", "get", "want", "there", "much", "many", "did", "from"]);

const subject = (text) => { const all = wordsOf(text), some = all.filter((word) => !LITTLE.has(word)); return some.length > 0 ? some : all; };

/** The pages that have every typed word at the start of one of their own words. First what somebody calls exactly this, with or
 *  without the little words, then a match in the name. */
export function search(typed, pages, limit = MOST) {
  const wanted = subject(typed), whole = wanted.join(" ");
  const has = (text) => { const own = wordsOf(text); return wanted.every((word) => own.some((mine) => mine.startsWith(word))); };
  const called = ({ also }) => isCalled(also, typed) || (whole !== "" && String(also ?? "").split(" ").some((name) => subject(name).join(" ") === whole));
  const hits = pages.filter((page) => called(page) || has(`${page.name} ${page.text ?? ""} ${page.readFolder ?? ""} ${page.words ?? ""} ${page.also ?? ""}`));
  const rank = (page) => called(page) ? 0 : has(page.name) ? 1 : 2;
  return [0, 1, 2].flatMap((at) => hits.filter((page) => rank(page) === at)).slice(0, limit);
}

function row({ to, act, val, id, name, named, text, readFolder, icon, keys }) {
  const inside = html`${ico(icon)}<span><strong${named && html` data-named`}>${name}</strong>${text && html`<small>${text}${readFolder && html` · Read in <bdi data-named>${readFolder}</bdi>`}</small>`}</span>${keys}`;
  const option = html`role="option" aria-selected="false" tabindex="-1" id="hit-${id ?? (to ? to.slice(2) : `${act}-${val}`)}"`;
  return to ? html`<a ${option} href="${address(to)}">${inside}</a>`
    : html`<button type="button" ${option} data-act="${act}" data-val="${val}">${inside}</button>`;
}
const group = ([title, pages]) => html`<div role="group" aria-label="${title}"><p aria-hidden="true">${title}</p>${pages.map(row)}</div>`;

/** `typing`: the person wants to write at once. Without it a phone keeps its keyboard down and shows the whole list. */
export function openFind({ me, state, typing = true } = {}) {
  const doing = actions(me), [places, ...others] = sections(), own = surfaces();
  const all = typing ? [places, ["Do", doing], ["AMC beside the chat", own], ...others] : [places, ...others];
  const kinds = { doing, surfaces: own, inChat: [], chats: [], agents: [], settings: [], industries: [],
    // The costs of a month stand on Home only for somebody with an account.
    pages: withOtherNames([places, ...others].flatMap(([, own]) => own)).filter(({ to }) => !me?.thisComputer || to !== "./home#cost") };
  show(html`<label class="find-in">${ico("search", 24)}<input id="find-in" type="text" role="combobox" enterkeyhint="go" autocomplete="off"
      autocapitalize="off" spellcheck="false" aria-label="Find" aria-expanded="true" aria-controls="found" aria-autocomplete="list"
      placeholder="What do you want to do or find?" ${typing && html`autofocus`}></label>
    <div id="found" class="found" role="listbox" aria-label="Results"${!typing && html` tabindex="-1" autofocus`}></div>
    <p class="found-none" hidden></p>`, { label: typing ? "Find" : "All tools", look: "finder" });
  const field = document.getElementById("find-in");
  const refresh = () => list(field, all, kinds, me);
  field.addEventListener("input", () => {
    delete field.dataset.steered;
    refresh();
  });
  field.addEventListener("keydown", steer);
  // The box closes before a row does its work. A setting of the page that is open changes only the end of the address.
  document.getElementById("found").addEventListener("click", ({ target }) => { if (target.closest("[role=option]")) shut(); });
  refresh();
  if (typing) readMore(me, (kind, rows) => {
    if (!field.isConnected) return;
    kinds[kind] = rows;
    if (field.value.trim()) refresh();
  }, state);
}

/** What can be done comes first, then chats and agents, settings, pages. A match in the name counts more than any other one. */
function hitsOf(typed, { doing, pages, industries, ...lists }) {
  const few = Object.values(lists).flatMap((rows) => search(typed, rows, OF_A_KIND));
  return search(typed, [...doing, ...few, ...pages.filter(({ to }) => !doing.some((one) => one.to === to))]);
}

/** The eight products and A4, each as a card beside the chat. */
const surfaces = () => SURFACES.map(({ id, icon, name, asks, also }) => ({ id: `surface-${id}`, icon, name, text: asks, words: also, also: id,
  ...(document.body.dataset.page === "chat" ? { act: "surface", val: id } : { to: `./chat?surface=${id}` }) }));

let tell = 0;
/** Draws what fits the typed words, marks the first hit, and says how many there are when the person stops typing. */
function list(field, all, kinds, me) {
  const typed = field.value.trim();
  // An example of an industry has words of everyday work, so it stands last.
  const hits = typed ? [...hitsOf(typed, kinds), ...lookInside(me, typed), ...search(typed, kinds.industries, OF_A_KIND)] : kinds.pages;
  const [found, none] = [document.getElementById("found"), document.querySelector(".found-none")];
  const marked = "steered" in field.dataset ? field.getAttribute("aria-activedescendant") : null; // more rows came meanwhile
  fill(found, html`${typed ? hits.map(row) : all.map(group)}`);
  found.scrollTop = 0;
  found.hidden = !hits.length;
  none.hidden = Boolean(hits.length);
  none.textContent = `Nothing in AMC has the words “${typed}”. Try one word.`;
  field.setAttribute("aria-expanded", String(Boolean(hits.length)));
  mark(field, typed ? document.getElementById(marked) ?? found.querySelector("[role=option]") : undefined);
  clearTimeout(tell);
  if (typed) tell = setTimeout(() => say(!hits.length ? none.textContent
    : `${hits.length} found.${hits[0].named && isCovered() ? "" : ` First: ${hits[0].name}`}`), 500);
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
  event.target.dataset.steered = "";
  mark(event.target, options.at((now < 0 && step < 0 ? 0 : now) + step) ?? options[0]);
}
