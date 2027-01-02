// A whole chat as a file: to read, to print, or for somebody who checks it. The last two come from the signed record
// (src/studio/nativeTaskExport.ts), and `amc session verify-export` checks them.
import { account } from "../self/facts.js";
import { html } from "../look/html.js";
import { btn, cmd, line } from "../look/kit.js";
import { ico } from "../look/icons.js";
import { macApp } from "../look/parts/account.js";
import { known, modelOf } from "./ais.js";
import { now } from "./flow.js";
import { nameOfChat } from "./list.js";
import { menu } from "./menus.js";
import { canForget, chatFile, signedRecord } from "./server.js";
import { answerText } from "./talk.js";
import { clock, over } from "./turns.js";
import { wordFile } from "./wordFile.js";

const nameNow = ({ state }) => nameOfChat(state.chat.task, state.names);
/** A name that every system takes for a file. */
const fileName = (name, kind) => `${name.replace(/[^\p{L}\p{N} _-]+/gu, "").trim().slice(0, 60) || "chat"}.${kind}`;
const WORD = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
const TYPES = { docx: WORD, md: "text/markdown", txt: "text/plain", html: "text/html", json: "application/json" };
export function saveText(name, text, kind = "md", type = TYPES[kind]) {
  const href = URL.createObjectURL(new Blob([text], { type }));
  const link = Object.assign(document.createElement("a"), { download: fileName(name, kind), href });
  link.click();
  setTimeout(() => URL.revokeObjectURL(href), 60_000);
  return link.download;
}

const writer = (turn, task) => modelOf(known(turn.provider ? turn : task));
const NO_ANSWER = "No answer came.";

/** The ways of one chat. A helper keeps its chats itself, so there AMC has only the words. */
function ways(_, button, api) {
  // Pressed in the menu of the chat, the button goes away with that menu, so the new one stands beside the button of the menu.
  const beside = button.closest("dialog") ? document.querySelector('.c-head [data-act="chat-menu"]') : button, { task } = api.state.chat;
  const recorded = document.documentElement.dataset.depth === "pro" && !task.helperId && (task.terminal || task.sessionId);
  menu(api, beside, "Save this chat", html`${line("file", "Text (Markdown)", { act: "save-text", text: "To read, and to use in other programs" })}
    ${line("save", "Print or save as PDF", { act: "save-print", text: "All questions and answers" })}
    ${line("edit", "Save as a Word file", { act: "save-chat-word", text: "To go on writing in Word or Pages" })}
    ${recorded && html`${canForget(api.state.sorted) && line("lock", "Every word, for somebody who checks it", { act: "save-ask", val: "words", text: "With the signed record" })}
    ${line("evidence", "The signed record without the words", { act: "save-ask", val: "record", text: "Shows whether somebody changed it" })}`}`, "c-right");
}

function asText(_, __, api) {
  const { turns, task } = now(api.state), name = nameNow(api);
  const parts = turns.map((turn) => ["**You**", turn.you, `**${writer(turn, task)}**${turn.at ? `, ${clock(turn.at)}` : ""}`, turn.say || NO_ANSWER].join("\n\n"));
  api.shut();
  saveText(name, `# ${name}\n\n${parts.join("\n\n---\n\n")}\n`);
}

const plain = (words) => html`<bdi class="c-plain">${words}</bdi>`;
function wholeChat(api) {
  const { turns, task } = now(api.state);
  return html`<h1 data-named>${nameNow(api)}</h1>${turns.map((turn) =>
    html`<section><h2>You</h2>${plain(turn.you)}${[...turn.files, ...turn.pictures.map(({ type }) => (type === "audio" ? "Audio" : "A picture"))].map((file) => html`<p class="c-from-chat">${ico("file", 16)}<span>${file}</span></p>`)}
      <h2>${writer(turn, task)}${turn.at && `, ${clock(turn.at)}`}</h2>${!turn.say ? html`<p>${NO_ANSWER}</p>` : task.helperId ? plain(turn.say) : answerText(turn)}</section>`)}`;
}

/** A Word file of one answer, or of the whole chat. The headings of an answer stand below the ones of the chat. */
function asWord(index, _, api) {
  const { turns, task } = now(api.state), turn = turns[index];
  const file = turn ? wordFile(task.helperId ? plain(turn.say) : answerText(turn)) : wordFile(wholeChat(api), { under: 2 });
  api.shut();
  saveText(nameNow(api), file, "docx");
}

function toPrint(_, __, api) {
  api.show(html`<article class="paper words c-page c-whole" tabindex="0" aria-label="The whole chat">${wholeChat(api)}</article>
    <div class="actions">${btn("Print", { act: "print", icon: "file", go: true })}${btn("Close", { act: "amc-shut", quiet: true })}</div>`,
  { label: "The whole chat as a page", look: "c-sheet" });
}

const LATER = " Messages after this moment are not in the file.";
/** What a person has to know before one of the two files for a check is saved. */
const FIRST = {
  words: { title: "Save every word?", text: "This file holds every word of the chat in clear. Whoever gets it can read it.", button: "Save the file" },
  record: { title: "Save the signed record?", button: "Save the record",
    text: "It lists each step with its time and its signature. Your messages and the answers are not in it. What a step wanted to do, an error text of an AI company, and parts of an answer of Gemini can stand in it." }
};
function first(what, _, api) {
  if (what === "record" && !api.me?.roles?.some((role) => role === "OWNER" || role === "AUDITOR")) {
    api.ask("Save the signed record?", html`Only an owner or an auditor can save the signed record.${!account(api.me) && " Make your own account first."}`,
      account(api.me) ? undefined : btn("Make an account", { act: "amc-account", val: "Save the signed record", go: true }));
    return;
  }
  const { title, text, button } = FIRST[what];
  api.ask(title, text + (over(api.state.chat.task) ? "" : LATER), html`${btn("Cancel", { act: "amc-shut" })}${btn(button, { act: "save-go", val: what, go: true })}`);
}

async function go(what, _, api) {
  const { task } = api.state.chat, name = nameNow(api), kind = what === "record" || macApp() ? "json" : "html"; // the app saves no pages
  api.ask(FIRST[what].title, "One moment. AMC checks the record of this chat.", "");
  let file;
  try { file = await (what === "record" ? signedRecord(task.terminal ? task.taskId : task.sessionId) : chatFile(task.taskId, kind)); }
  catch (error) {
    api.shut();
    if (!error?.code?.startsWith("NATIVE_") && ![404, 409].includes(error?.status)) throw error;
    api.ask("AMC saved nothing", what === "record" ? "The record of this chat did not pass its checks. Type amc doctor in a terminal." : error.message);
    return;
  }
  if (api.state.signedOut) return;
  const { text, fingerprint, cut = 0, missing = 0 } = file, saved = saveText(name, text, kind);
  api.show(html`<h2 tabindex="-1">The file is saved</h2><p>“${saved}” lies with your downloads. Whoever checks it needs this line as well. Send it another way than the file, for example by phone, so that nobody can change both on the way.</p>
    <div class="c-hand">${cmd(`amc session verify-export "${saved}" --expect-monitor ${fingerprint}${cut > 0 ? " --accept-unverifiable-content" : ""}`, null)}</div>
    ${cut > 0 && html`<p>AMC hid keys and passwords that it recognized, or shortened very long text, in ${cut === 1 ? "1 place" : `${cut} places`}. The check cannot compare ${cut === 1 ? "that place" : "these places"} with the record.</p>`}
    ${missing > 0 && html`<p>AMC could not read ${missing === 1 ? "1 part" : `${missing} parts`} of the chat. The file says where.</p>`}
    <div class="actions">${btn("Close", { act: "amc-shut" })}</div>`, { label: "The file is saved", look: "ask" });
}

export const saveActs = { "save-chat": ways, "save-text": asText, "save-print": toPrint, "save-word": asWord, "save-chat-word": asWord, "save-ask": first, "save-go": go };
