// What a person can do with an answer, and with a whole chat: copy it, ask for it in another form, open it as a page, go
// on from it in a new chat, give the chat a name, take it out of the list.
import { recordMenu } from "./record.js";
import { withWork } from "./setup.js";
import { fill, html } from "../look/html.js";
import { btn, line } from "../look/kit.js";
import { ico } from "../look/icons.js";
import { known, modelOf } from "./ais.js";
import { ask, newNumber, refuse } from "./ask.js";
import { field, keepDraft, write } from "./bar.js";
import { now, openChat, refresh } from "./flow.js";
import { nameOfChat } from "./list.js";
import { menu } from "./menus.js";
import { aloudLines } from "./reading.js";
import { carried } from "./tune.js";
import { canAskBoth } from "./two.js";
import { archive } from "./send.js";
import { act, answerAsk, canForget, canMove, forgetLine, rename, signal } from "./server.js";
import { GO_ON, WISHES, answerText, asWords, buildLink } from "./talk.js";
import { usageFacts } from "../nativeTasksView.js";
import { canChange, clock, over, sumOf, wordsOnly } from "./turns.js";

const LANGUAGES = {
  de: "German", en: "English", fr: "French", es: "Spanish", it: "Italian", pt: "Portuguese", tr: "Turkish", ar: "Arabic",
  hi: "Hindi", zh: "Chinese"
};
const turnAt = (api, index) => now(api.state).turns[index];
const nameNow = ({ state }) => nameOfChat(state.chat.task, state.names);

/* ---- an answer ---- */

const RECAP = "What happened here? In at most five short lines: what I wanted, what is done, and what is still open.";
const OLD = 8 * 3_600_000, ENOUGH = 3; // milliseconds, questions
/** After a break: one press asks for a recap. It never goes out by itself. */
export function recap({ turns, task, busy, fail, two, readOnly, stale, pending }) {
  const at = turns.at(-1)?.at;
  return Boolean(task && at) && turns.length >= ENOUGH && Date.now() - new Date(at).getTime() > OLD && !busy && !fail && !two && !readOnly && !stale
    && !pending && !task.helperId && !over(task) && html`<div class="c-recap">${btn("What happened here?", { act: "recap" })}
    <span class="tiny">This asks the AI once more.</span></div>`;
}

/** Sends a wish as a question of its own, and tells AMC which button it was: after some time it offers to remember it. */
async function wish(api, words, name) {
  api.shut();
  const helper = api.state.ai?.helperId;
  if (!(await ask(api, words, [], undefined, name?.startsWith("answers."))) || !name || helper) return;
  const id = api.state.open, question = await signal(name, id);
  if (question && api.state.open === id) api.draw({ ask: question });
}

/** An answer without what belongs to this page only: the buttons, and the head over a block of code. */
function forLetter(say) {
  const sheet = document.createElement("template");
  fill(sheet, asWords(say));
  for (const part of sheet.content.querySelectorAll(".w-head, button")) part.remove();
  return sheet.innerHTML;
}
/** Copies the words with their form: a heading stays a heading in a letter, and plain programs get the same as text. */
const copyAnswer = async (index, button, api) => {
  const { say, n } = turnAt(api, index), id = api.state.open;
  const copied = await api.copy(say, { button, rich: api.state.ai?.helperId ? undefined : forLetter(say) });
  if (copied && n && api.state.open === id && !api.state.offered) api.draw({ offered: n });
  return copied;
};

/** An AI can change only its last answer. An older one can be read, saved, and gone on from. */
function more(index, button, api) {
  const view = now(api.state), last = Number(index) === view.turns.length - 1;
  const brief = buildLink(view, view.turns[index], last);
  const could = !view.readOnly && !view.task.trial && !view.task.queue && canMove(view.task) && view.turns[index].n !== null;
  const from = could && wordsOnly(view.turns.slice(0, Number(index) + 1));
  menu(api, button, "With this answer", html`${last && !view.readOnly && !over(view.task) && html`${line("globe", "In another language", { act: "language" })}
    ${line("retry", "Try again", { act: "wish", val: "again", text: "Another answer to the same question" })}
    ${canAskBoth(view) && line("agents", "Ask another AI", { act: "other", text: "Two answers side by side" })}`}
    ${brief && line("agents", "Let an agent do this", { to: brief })}
    ${view.turns[index].say && aloudLines(index)}
    ${line("file", "Open as a page", { act: "page", val: index, text: "To print or to save" })}
    ${from && line("chat", "Start a new chat from here", { act: "branch", val: index, text: "This one stays as it is" })}
    ${could && !from && html`<p class="tiny">This chat used a folder or a picture. AMC can copy only words.</p>`}`);
}

const language = (_, __, api) => api.show(html`<h2 class="menu-head" tabindex="-1">In which language?</h2>${
  Object.entries(LANGUAGES).map(([code, name]) =>
    html`<button type="button" data-act="say-in" data-val="${code}"><strong>${name}</strong></button>`)}`,
{ label: "In which language?", look: "menu c-pop c-tongues" });

function page(index, _, api) {
  const turn = turnAt(api, index), { say, at } = turn;
  const day = at && new Date(at).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" });
  api.show(html`<article class="paper words c-page" tabindex="0" aria-label="The answer">${api.state.ai?.helperId ? html`<bdi class="c-plain">${say}</bdi>` : answerText(turn)}
    <p class="c-from-chat">${ico("file", 16)}<span>${nameNow(api)}${day && `, ${day}`}</span></p></article>
    <div class="actions">${btn("Print", { act: "print", icon: "file", go: true })}${
      btn("Copy the text", { act: "copy", val: index, icon: "copy" })}${
      btn("Save as a file", { act: "save", val: index, icon: "save" })}${btn("Close", { act: "amc-shut", quiet: true })}</div>`,
  { label: "The answer as a page", look: "c-sheet" });
}

/** A name that every system takes for a file. */
const fileName = (name, ending) => `${name.replace(/[^\p{L}\p{N} _-]+/gu, "").trim().slice(0, 60) || "chat"}.${ending}`;
export function saveText(name, text, ending = "md", type = "text/markdown") {
  const href = URL.createObjectURL(new Blob([text], { type }));
  const link = Object.assign(document.createElement("a"), { download: fileName(name, ending), href });
  link.click();
  setTimeout(() => URL.revokeObjectURL(href), 60_000);
}
const save = (index, _, api) => saveText(nameNow(api), `${turnAt(api, index).say}\n`);

/** A copy of the chat up to one answer. The old chat stays as it is. */
async function branch(index, _, api) {
  api.shut();
  api.toast("AMC copies the chat up to here. This takes some seconds.");
  const { task } = api.state.chat;
  const next = await act(task, "fork", { clientRequestId: newNumber(), words: true, upTo: turnAt(api, index).n });
  await openChat(api, next.taskId);
  api.draw({ next: "A new chat from here. The old one stays as it is." });
  await refresh(api);
}

/** An own question once more, to change it. What stood before it is copied into a new chat, and nothing is sent by itself. */
async function changeQuestion(index, _, api) {
  const view = now(api.state), { task } = view;
  if (!canChange(view, Number(index))) return;
  const { you, files, n } = view.turns[index], ai = known(task), first = n === 1;
  if (first) {
    const tune = await carried(task, ai).catch(() => ({}));
    await openChat(api, "new");
    if (api.state.open !== "new" || api.state.chat) return;
    api.draw({ ai, tune, web: task.tools === "web", folder: null, settings: {}, work: false });
  } else {
    api.toast("AMC copies the chat up to here. This takes some seconds.");
    const { taskId } = await act(task, "fork", { clientRequestId: newNumber(), words: true, upTo: n - 1 });
    await openChat(api, taskId);
    if (api.state.open !== taskId) return;
    api.draw({ next: "You changed a question here. The old chat stays as it is." });
    await refresh(api);
    if (api.state.open !== taskId) return;
  }
  const typed = [you, field().value].filter(Boolean).join("\n\n");
  write(typed);
  keepDraft(api.state.open, typed);
  api.set({ typed });
  field().focus();
  field().setSelectionRange(you.length, you.length);
  if (files.length) refuse(api, "Add the file again, then send your words. AMC does not keep files for a second try.");
  else if (first) api.toast("Change your question and send it. The old chat stays as it is.");
}

/* ---- what AMC knew about the person, and the one question ---- */

const usedBox = (_, button, api) => menu(api, button, "What the AI knew about you", html`${api.state.used.map(({ id, text }) =>
  html`<div class="c-line"><span>${text ?? "The words of this line were deleted."}</span>${
    btn("Forget", { act: "forget", val: id, quiet: true })}</div>`)}`);

async function forget(id, _, api) {
  await forgetLine(id);
  api.shut();
  api.draw({ used: api.state.used.filter((one) => one.id !== id) });
  api.toast("Forgotten. This chat keeps the words it was given.");
}

async function yes(_, __, api) {
  const { id, text } = api.state.ask;
  await answerAsk(id, { answer: "yes", text });
  api.draw({ ask: null });
  api.toast("Remembered. It stands in About you.");
}

async function no(_, __, api) {
  await answerAsk(api.state.ask.id, { answer: "no" });
  api.draw({ ask: null });
}

/* ---- a chat ---- */

/** The one place for the words about the end of a chat. They promise what AMC can keep, and nothing more. */
const GONE = {
  forget: {
    line: "Delete this chat", small: "The record of it stays, without the words", title: "Delete this chat?",
    text: "The words are gone for good, on this computer and in your list. AMC keeps a record that a chat took place, "
      + "without the words.", button: "Delete it", done: "The chat is deleted."
  },
  archive: {
    line: "Take it out of the list", small: "It ends. Its words stay in the record", title: "Take this chat out of the list?",
    text: "The chat ends, and you do not see it here any more. AMC keeps its words in the record on this computer.",
    button: "Take it out", done: "The chat is out of the list."
  }
};
/** A chat that used a folder has a record of real work. Its words cannot go. */
const wayOut = ({ can, chat: { task } }) => (canForget(can) && task.tools === "none" ? "forget" : "archive");

/** What the chat cost until now. Tokens are the pieces in which an AI counts words, so they stand there in Pro only. AMC gives
 *  the two counts as they were reported and never adds them. */
function soFar(task, sum) {
  const cost = sumOf(sum), counts = usageFacts(task), count = (field) => (counts.usage.totals[field].observedTokens ?? 0).toLocaleString("en-GB");
  const tokens = counts && `${counts.usage.status === "partial" ? "At least " : ""}${count("inputTokens")} tokens in, ${count("outputTokens")} out`;
  return (cost || tokens) && html`<p class="c-sum${!cost && html` pro`}">This chat so far: ${cost && `${cost}. `}${tokens && html`<span class="pro">${tokens}.</span>`}</p>`;
}

function chatMenu(_, button, api) {
  const { task } = api.state.chat, out = GONE[wayOut(api.state)];
  menu(api, button, nameNow(api), html`${soFar(task, api.state.sum)}${!task.trial && canMove(task) && line("edit", "Give it another name", { act: "name" })}
    ${line("save", "Save it as a file", { act: "save-chat" })}${
      task.trial ? "" : withWork(task) || api.state.work ? recordMenu(now(api.state))
        : !task.helperId && line("close", out.line, { act: "gone", text: out.small })}`, "c-right");
}

const nameBox = (_, __, api) => api.show(html`<h2 tabindex="-1">Another name for this chat</h2><form class="c-name" data-act="rename">
  <label for="c-new-name">Name</label><input id="c-new-name" autofocus maxlength="80" autocomplete="off" value="${nameNow(api)}">
  <div class="actions">${btn("Keep this name", { act: "rename", go: true })}</div></form>
  <button type="button" class="icon-btn pop-x" data-act="amc-shut" aria-label="Close">${
    ico("close")}</button>`, { label: "Another name for this chat", look: "ask" });

async function keepName(_, __, api) {
  const { chat, chats } = api.state, task = await rename(chat.task, document.getElementById("c-new-name").value.trim());
  api.shut();
  api.draw({ chat: { ...chat, task }, chats: chats.map((one) => (one.taskId === task.taskId ? task : one)), fresh: false });
}

function saveChat(_, __, api) {
  const { turns, task } = now(api.state);
  const parts = turns.map(({ you, at, say, ...turn }) => ["**You**", you,
    `**${modelOf(known(turn.provider ? turn : task))}**${at ? `, ${clock(at)}` : ""}`, say || "No answer came."].join("\n\n"));
  api.shut();
  saveText(nameNow(api), `# ${nameNow(api)}\n\n${parts.join("\n\n---\n\n")}\n`);
}

function gone(_, __, api) {
  const { title, text, button } = GONE[wayOut(api.state)];
  api.ask(title, text, html`${btn("Keep it", { act: "amc-shut" })}${btn(button, { act: "gone-yes", cls: "stop" })}`);
}

/** Why AMC keeps a chat in the list. */
const NEVER_ENDED = "Its last question never came to an end, and AMC keeps such a chat in sight.";
const STAYS = { NATIVE_ARCHIVE_UNCERTAIN: NEVER_ENDED, NATIVE_NO_SESSION: NEVER_ENDED,
  NATIVE_ARCHIVE_NOT_CLOSED: "AMC could not close it. Try again in a moment." };

async function goneYes(_, __, api) {
  const { task } = api.state.chat, way = wayOut(api.state);
  api.ask(GONE[way].title, "One moment. This can take some seconds.", "");
  try {
    if (way === "forget") await act(task, "forget", { confirmed: true }); else await archive(task);
  } catch (error) {
    api.shut();
    if (!STAYS[error?.code]) throw error;
    api.toast(`This chat stays in the list. ${STAYS[error.code]}`, { stay: true });
    return;
  }
  await afterGone(api, task, GONE[way].done);
}

async function afterGone(api, { taskId }, words) {
  const chats = api.state.chats.filter((one) => one.taskId !== taskId);
  api.shut();
  api.set({ chats });
  // The person can have closed the box and opened another chat while AMC was at work.
  if (api.state.chat.task?.taskId === taskId) await openChat(api, chats[0]?.taskId ?? "new", "replaceState"); else api.draw({});
  api.toast(words);
}

export const acts = {
  wish: (name, _, api) => wish(api, WISHES[name], name === "again" ? null : `answers.${name}`),
  "say-in": (code, _, api) => wish(api, `Say it in ${LANGUAGES[code]}.`, `language.${code}`),
  "go-on": (_, __, api) => ask(api, GO_ON),
  recap: (_, __, api) => ask(api, RECAP),
  "change-question": changeQuestion, copy: copyAnswer, more, language, page, save, branch, print: () => print(),
  used: usedBox, forget, yes, no,
  "chat-menu": chatMenu, name: nameBox, rename: keepName, "save-chat": saveChat, gone, "gone-yes": goneYes
};
