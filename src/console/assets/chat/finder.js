// "Look in what was said too": the words that a person remembers, in the messages and answers of the person's own chats.
// AMC looks a few seconds at a time (src/studio/nativeTaskSearch.ts) and keeps nothing of it. Nor does this page: the
// words and the lines are gone with the next reload.
import { day } from "../look/dates.js";
import { fill, html } from "../look/html.js";
import { ico } from "../look/icons.js";
import { searchSaid } from "./server.js";
import { itsAgent, itsPage } from "./taskAddress.js";
import { clock, dayOf } from "./turns.js";

const HOSTS = ".c-list, .c-listpop"; // the column, and the same list in a box
const LEAST = 2;
const enough = (typed) => (typed.match(/[\p{L}\p{N}]/gu)?.length ?? 0) >= LEAST;
const when = (time) => (dayOf(time) === "Today" ? clock(time) : day(time, { year: false }));

const hit = (state) => ({ number, name, at, line, readFolder: folder, agentId = state.agent }) => {
  const other = agentId !== state.agent, lines = html`<strong data-named>${name}</strong>${folder && html`<small>Read in <bdi data-named>${folder}</bdi></small>`}<small>${other && `${itsAgent(agentId, state)} · `}${when(at)}</small><span class="c-quote">${line}</span>`;
  return html`<li class="c-hit">${other ? html`<a class="c-open" href="${itsPage(agentId, number)}">${lines}</a>` : html`<button type="button" class="c-open" data-act="open" data-val="${number}">
  ${lines}</button>`}</li>`;
};
const unread = (count) => count > 0 && html`<p class="c-none">AMC could not read the words of ${count === 1 ? "1 chat" : `${count} chats`}.</p>`;

function inside(state) {
  const { said: found } = state, { hits = [], busy, after, problem } = found ?? {}, mine = state.agent === "default" ? "your chats" : "your chats with this agent";
  return html`<button type="button" class="c-act" data-act="look-said">${ico("search", 20)}<span>Look in what was said too</span></button>
    ${found && html`<div class="c-hits"><h2 tabindex="-1">Said in ${mine}</h2>${hits.length > 0 && html`<ul>${hits.map(hit(state))}</ul>`}${
    busy ? html`<p class="c-none">AMC looks through your chats…</p>` : problem ? html`<p class="c-none">${problem}</p>
      <button type="button" class="c-act" data-act="look-said" data-val="${after ?? ""}">${ico("retry", 20)}<span>Try again</span></button>` : html`${
    hits.length === 0 && !after && html`<p class="c-none">These words were not said in ${mine}.</p>`}${unread(found.unread)}${
    after && html`<button type="button" class="c-act" data-act="look-said" data-val="${after}">${ico("search", 20)}<span>Go on searching</span></button>`}`}</div>`}`;
}

/** Below the names in the list. It shows itself while something is typed ({@link fitSaid}). */
export const saidPart = (state) => html`<div class="c-said" data-said data-for="${state.said?.words ?? ""}" hidden>${inside(state)}</div>`;

/** What was found belongs to the words that were looked for. With other words in the field the button stands there again. */
export function fitSaid(host, typed) {
  const part = host.querySelector("[data-said]");
  if (!part) return;
  const same = part.dataset.for === typed, hits = part.querySelector(".c-hits");
  part.hidden = !enough(typed);
  part.querySelector("[data-act]").hidden = same;
  if (hits) hits.hidden = !same;
}

const wordsIn = (host) => host?.querySelector("[data-find]")?.value.trim() ?? "";
function show(api, said) {
  api.set({ said });
  for (const host of document.querySelectorAll(HOSTS)) {
    const part = host.querySelector("[data-said]");
    if (!part) continue;
    part.dataset.for = said.words;
    fill(part, inside(api.state));
    fitSaid(host, wordsIn(host));
  }
}

const REFUSED = { CHAT_PRIVATE: "Sign in on this computer to search your chats." };
const say = ({ hits, after }) => `${hits.length === 1 ? "1 chat" : `${hits.length} chats`} with these words${after ? " so far" : ""}`;

/** Looks through the chats, or goes on behind the chat `after`. */
async function look(api, host, after) {
  const words = wordsIn(host), before = after ? api.state.said : null, run = {};
  if (!words) return;
  if (!enough(words)) return api.toast("Type at least 2 letters.");
  const inHand = host.querySelector("[data-said]")?.contains(document.activeElement);
  show(api, { words, hits: before?.hits ?? [], busy: true, run });
  let next;
  try {
    const found = await searchSaid(words, after || undefined);
    const known = new Set(before?.hits.map(({ number }) => number));
    next = { words, hits: [...before?.hits ?? [], ...found.hits.filter(({ number }) => !known.has(number))], after: found.after, unread: (before?.unread ?? 0) + found.unread };
  } catch (error) {
    next = { words, hits: before?.hits ?? [], unread: before?.unread, after, problem: REFUSED[error?.code] ?? (/^NATIVE_(?:SEARCH_|TAMPERED$)/.test(error?.code) ? error.message : "AMC could not look through your chats. Try again.") };
  }
  if (api.state.said?.run !== run || api.state.signedOut) return; // other words, or another person
  show(api, next);
  // The button that was pressed is gone. The keyboard goes on at what was found.
  if (inHand && host.isConnected && document.activeElement === document.body) host.querySelector(".c-hits h2")?.focus();
  api.say(next.problem ?? say(next));
}

const WANTED = "amc-chat-look-for", ASKED = "amc-look-for";
/** From Find on any page (look/findMore.js): the list of chats looks for these words. They wait in this window only and stand in no address. */
export function lookInChats(words) {
  sessionStorage.setItem(WANTED, words);
  if (document.body.dataset.page === "chat") dispatchEvent(new Event(ASKED));
  else location.assign("./chat");
}
/** The chat page calls this once. */
export function hearFind(api, showChats, signal) {
  const start = () => {
    const words = sessionStorage.getItem(WANTED);
    sessionStorage.removeItem(WANTED);
    if (!words || api.state.example) return;
    if (!document.querySelector(".c-list")?.getClientRects().length) showChats();
    const host = document.querySelector("dialog[open] .c-listpop") ?? document.querySelector(".c-list"), box = host?.querySelector("[data-find]");
    if (!box) return;
    box.value = words;
    box.dispatchEvent(new Event("input", { bubbles: true }));
    box.focus();
    void look(api, host);
  };
  addEventListener(ASKED, start, { signal });
  start();
}

export const finderActs = {
  "look-said": (after, button, api) => look(api, button.closest(HOSTS), after)
};
/** Enter in the search field does the same as the button. */
export function enterLooks(event, api) {
  if (event.key !== "Enter" || event.isComposing || !event.target.matches?.("[data-find]")) return;
  event.preventDefault();
  void look(api, event.target.closest(HOSTS));
}
