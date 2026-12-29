// How the page Old chats looks: the list, one chat to read, and the chats that were found in the files of a person.
import { html } from "../look/html.js";
import { ico } from "../look/icons.js";
import { btn } from "../look/kit.js";
import { day as dayOf } from "../look/dates.js";
import { lede, table } from "../look/parts/facts.js";
import { words } from "../look/words.js";
import { PROGRAMS } from "./read.js";

export const ON_PAGE = 100;
export const chats = number => number === 1 ? "1 chat" : `${number.toLocaleString("en-US")} chats`;
const day = at => at > 0 ? dayOf(at, { short: true }) : "";
const from = ({ program, folder, turns }) => [PROGRAMS[program], folder, typeof turns === "number" && (turns === 1 ? "1 message" : `${turns} messages`)].filter(Boolean).join(" · ");
const NO_RECORD = "AMC did not record these chats, so they are no evidence.";

const more = (shown, all) => all > shown && html`<div class="actions">${btn(`Show ${Math.min(ON_PAGE, all - shown)} more`, { act: "o-more" })}</div>`;
const choose = html`${btn("Choose a folder", { act: "o-folder", go: true })}${btn("Choose files", { act: "o-files" })}`;

const how = open => html`<details class="o-how" id="o-how"${open && html` open`}><summary>Where the other programs keep their chats</summary>
  ${table(["Program", "What to choose"], [
    ["Claude Code", "the folder .claude/projects in your home folder"],
    ["Codex", "the folder .codex/sessions in your home folder"],
    ["pi", "the folder .pi/agent/sessions in your home folder"],
    ["ChatGPT and Claude on the web", "Ask there for a copy of your data. Then choose the ZIP file that you get."]
  ], "Where the other programs keep their chats")}
  <p>A name that begins with a dot is hidden. On a Mac, press ⌘⇧. in the window for choosing to see it.</p>
  <p>Your browser may ask if it can upload the files. They stay on this computer. AMC keeps only the chats that you tick, and the other program stays as it is.</p></details>`;

const row = (one, said) => html`<li><a href="#${one.id}"><span><strong data-named>${one.title}</strong><small>${from(one)}</small>${said && html`<small class="o-said">${said}</small>`}</span><span class="o-when">${day(one.at)}</span></a></li>`;

function listView({ list, hits, wanted = "", shown = ON_PAGE }) {
  if (list.problem) return html`${lede("Old chats.", "AMC cannot show them.", list.problem)}`;
  if (list.chats.length === 0) return html`${lede("Old chats.", "Bring the ones you had elsewhere.", "Chats from Claude Code, Codex, pi, ChatGPT and Claude. Here you can read them, find words in them, and go on with one.")}
    <div class="actions" data-lamp>${choose}</div>${how(true)}`;
  const said = hits && new Map(hits.map(hit => [hit.id, hit.said])), rows = said ? list.chats.filter(({ id }) => said.has(id)) : list.chats;
  return html`${lede("Old chats.", `${chats(list.chats.length)} from other programs.`, `Only you see them. ${NO_RECORD}`)}
    <div class="o-tools"><form class="o-find" data-act="o-find" role="search">${ico("search", 20)}<label class="sr" for="o-words">Find words in your old chats</label>
      <input id="o-words" name="words" type="search" placeholder="Find words in them, then press Enter" autocomplete="off" maxlength="200" value="${wanted}"></form>
      ${btn("Bring more", { act: "o-bring" })}${btn("Delete all…", { act: "o-delete-all", quiet: true })}</div>
    ${said && html`<p class="o-note" role="status">${rows.length === 0 ? `No old chat has the words ${wanted}.` : `${chats(rows.length)} with ${wanted}.`} ${btn("Show all", { act: "o-all", quiet: true })}</p>`}
    <ul class="o-list" role="list">${rows.slice(0, shown).map(one => row(one, said?.get(one.id)))}</ul>${more(shown, rows.length)}`;
}

function readView({ one: { chat, turns } }) {
  const name = PROGRAMS[chat.program];
  return html`<a class="back" href="#">${ico("back", 18)}<span>Old chats</span></a>${lede("", html`<span data-named>${chat.title}</span>`, [from(chat), day(chat.at)].filter(Boolean).join(" · "))}
    <p class="o-note">Brought over. AMC did not record this.${chat.cut && " The beginning was too long and is not here."} What the AI did with tools is not here either.</p>
    <div class="actions" data-lamp>${btn("Go on in a new chat", { act: "o-go-on", go: true })}${btn("Delete it…", { act: "o-delete", val: chat.id })}</div>
    <ol class="o-turns" role="list">${turns.map(({ who, text }) => html`<li><h2>${who === "you" ? "You" : name}</h2>${who === "you" ? html`<div class="o-you">${text}</div>` : html`<div class="words">${words(text)}</div>`}</li>`)}</ol>`;
}

function foundView({ found, picked, shown = ON_PAGE, reading, sending }) {
  const top = html`<button type="button" class="back" data-act="o-stop">${ico("back", 18)}<span>Old chats</span></button>`;
  if (reading) return html`${top}${lede("One moment.", `AMC reads ${reading.of === 1 ? "the file" : `${reading.of.toLocaleString("en-US")} files`}.`)}<p role="status" id="o-progress">${reading.done} of ${reading.of}</p>`;
  if (!found) return html`${top}${lede("Old chats.", "Bring more.")}<div class="actions" data-lamp>${choose}</div>${how(true)}`;
  const already = found.chats.filter(({ here }) => here === "same").length, ticked = found.chats.filter(({ key }) => picked.has(key)).length;
  return html`${top}${lede(`${chats(found.chats.length)} found.`, already === found.chats.length ? "All of them are here already." : "Tick what you want here.",
      [already > 0 && already < found.chats.length && `${chats(already)} of them ${already === 1 ? "is" : "are"} here already.`, found.left > 0 && `AMC read the newest files and left out ${found.left.toLocaleString("en-US")} older ones.`, "AMC hides keys and passwords that it recognizes."].filter(Boolean).join(" "))}
    <div class="actions" data-lamp>${btn(sending ? "One moment…" : ticked === 0 ? "Tick a chat first" : `Bring ${chats(ticked)}`, { act: "o-take", go: true, off: ticked === 0 || !!sending })}
      ${btn(ticked === 0 ? "Tick all" : "Take all ticks out", { act: "o-tick-all" })}</div>
    <ul class="o-list" role="list">${found.chats.slice(0, shown).map((one, index) => html`<li><label><input type="checkbox" id="o-t-${index}" data-tick="${one.key}"${picked.has(one.key) && html` checked`}>
      <span><strong data-named>${one.title}</strong><small>${from({ ...one, turns: one.turns.length })}${one.here && html` · ${one.here === "same" ? "Here already" : "Longer than the one here"}`}</small></span><span class="o-when">${day(one.at)}</span></label></li>`)}</ul>${more(shown, found.chats.length)}`;
}

export function oldChatsView(s) {
  if (s.loading) return html`<h1>Old chats</h1><p role="status">One moment.</p>`;
  if (s.one) return readView(s);
  return s.bringing ? foundView(s) : listView(s);
}
