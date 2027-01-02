// What a person can do with an answer, and with a whole chat: copy it, ask for it in another form, open it as a page, go
// on from it in a new chat, give the chat a name, take it out of the list.
import { chosen } from "../choices.js";
import { mustUncover } from "../look/coverRule.js";
import { day as date } from "../look/dates.js";
import { controls, recordMenu } from "./record.js";
import { onWeb, withWork } from "./setup.js";
import { fill, html } from "../look/html.js";
import { btn, line } from "../look/kit.js";
import { ico } from "../look/icons.js";
import { LANGUAGES } from "../mine/facts.js";
import { known } from "./ais.js";
import { ask, filesOf, newNumber } from "./ask.js";
import { bringWords, field, goesOnIn, keepDraft, write } from "./bar.js";
import { now, openChat, refresh } from "./flow.js";
import { nameOfChat } from "./list.js";
import { awaitDrawing } from "./made.js";
import { isAway, isPinned, keep, nextOpen } from "./marks.js";
import { menu } from "./menus.js";
import { canUnread } from "./news.js";
import { aloudLines } from "./reading.js";
import { carried } from "./tune.js";
import { canAskBoth } from "./two.js";
import { keyWords } from "../look/keys.js";
import { chatLocation } from "./taskAddress.js";
import { isPrivate } from "./private.js";
import { projectLine } from "./project.js";
import { saveText } from "./save.js";
import { canScript, scriptBox } from "./script.js";
import { reportFile } from "./study.js";
import { archive } from "./send.js";
import { canShorten } from "./shorten.js";
import { act, answerAsk, rawId, askDeletion, canForget, canMove, deleteWords, forgetLine, rename, signal } from "./server.js";
import { GO_ON, WAYS, WISHES, answerText, asWords, buildLink } from "./talk.js";
import { usageFacts } from "../nativeTasksView.js";
import { canChange, over, sentHelpers, sumOf, turnsOf, wordsOnly } from "./turns.js";
import { dropList } from "./waiting.js";
import { beginsWith, forkWhole } from "./whole.js";

const turnAt = (api, index) => now(api.state).turns[index];
const nameNow = ({ state }) => nameOfChat(state.chat.task, state.names);

/* ---- an answer ---- */

/** Sends a wish as a question of its own, and tells AMC which button it was: after some time it offers to remember it. */
async function wish(api, words, name) {
  api.shut();
  const helper = api.state.ai?.helperId;
  if (!(await ask(api, words, [], undefined, name?.startsWith("answers."))) || !name || helper || isPrivate(now(api.state))) return; // AMC remembers no wish of a private chat
  const id = api.state.open, question = await signal(name, id);
  if (question && api.state.open === id) api.draw({ ask: question });
}

/** "Draw it" at a diagram that the AI wrote as text. AMC does not read that language, so the AI draws it, in one more answer. */
function drawIt(_, button, api) {
  const { task, busy, readOnly } = now(api.state);
  if (readOnly || over(task)) return api.toast("You can only read this chat, so the AI draws nothing in it.");
  if (busy) return api.toast("The AI is still writing. Press “Draw it” again after the answer.");
  const begins = button.closest(".w-code").querySelector('[data-act="amc-copy"]').dataset.val.replace(/["“”`\s]+/g, " ").trim().slice(0, 80);
  awaitDrawing(api);
  return wish(api, `Draw this diagram as one complete SVG in an svg block. Its text begins with “${begins}”.`);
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

/** AMC kept a record of what went to the AI: not for a program that a person signed in to, and only for a person with an account. */
const canTell = (api, { n }) => Boolean(n) && !api.me?.thisComputer && !api.state.ai?.helperId;

/** An AI can change only its last answer. An older one can be read, saved, and gone on from. */
function more(index, button, api) {
  const view = now(api.state), last = Number(index) === view.turns.length - 1;
  const brief = buildLink(view, view.turns[index], last);
  const could = !view.readOnly && !view.task.trial && !view.task.queue && canMove(view.task) && view.turns[index].n !== null;
  const all = wordsOnly(view.turns.slice(0, Number(index) + 1));
  menu(api, button, "With this answer", html`${last && !view.readOnly && !over(view.task) && html`${line("globe", "In another language", { act: "language" })}
    ${line("retry", "Try again", { act: "wish", val: "again", text: "Another answer to the same question" })}
    ${canAskBoth(view) && line("agents", "Ask another AI", { act: "other", text: "Two answers side by side" })}`}
    ${brief && line("agents", "Let an agent do this", { act: "agent-make", val: index, text: "What you wrote becomes its job" })}
    ${view.turns[index].say && aloudLines(index)}
    ${line("file", "Open as a page", { act: "page", val: index, text: "To print or to save" })}
    ${view.turns[index].say && line("save", "Save as a Word file", { act: "save-word", val: index, text: "To go on writing in Word or Pages" })}
    ${canTell(api, view.turns[index]) && line("evidence", "What was this AI told?", { act: "told", val: index, text: "Every part, and who wrote it" })}
    ${could && line("chat", "Start a new chat from here", { act: "branch", val: index, text: all ? "This one stays as it is" : "It gets the words up to here, with the text of attached files. Steps and pictures stay in this one" })}`);
}

const language = (_, __, api) => api.show(html`<h2 class="menu-head" tabindex="-1">In which language?</h2>${
  Object.entries(LANGUAGES).map(([code, name]) =>
    html`<button type="button" data-act="say-in" data-val="${code}"><strong>${name}</strong></button>`)}`,
{ label: "In which language?", look: "menu c-pop c-tongues" });

function page(index, _, api) {
  const turn = turnAt(api, index), { say, at } = turn;
  const day = at && date(at);
  api.show(html`<article class="paper words c-page" tabindex="0" aria-label="The answer">${api.state.ai?.helperId ? html`<bdi class="c-plain">${say}</bdi>` : answerText(turn)}
    <p class="c-from-chat">${ico("file", 16)}<span><span data-named>${nameNow(api)}</span>${day && `, ${day}`}</span></p></article>
    <div class="actions">${btn("Print", { act: "print", go: true })}${
      btn("Copy the text", { act: "copy", val: index })}${
      say && btn("Save as a Word file", { act: "save-word", val: index })}${
      btn("Save as a file", { act: "save", val: index })}${btn("Close", { act: "amc-shut", quiet: true })}</div>`,
  { label: "The answer as a page", look: "c-sheet" });
}

/** The question itself, with nothing added, for `amc ask - < question.txt`. */
const saveQuestion = (_, __, api) => saveText("question", now(api.state).turns.at(-1).you, "txt");
const save = (index, _, api) => saveText(nameNow(api), reportFile(turnAt(api, index)));

/** A copy of the chat up to one answer. The old chat stays as it is. */
const branch = (index, _, api) => copyOn(api, now(api.state).turns.slice(0, Number(index) + 1), turnAt(api, index).n);
async function copyOn(api, turns, upTo) {
  api.shut();
  api.toast("AMC copies the chat. This takes some seconds.");
  const { task } = api.state.chat;
  const next = await act(task, "fork", { clientRequestId: newNumber(), words: true, upTo, ...(!wordsOnly(turns) && { stepsStay: true }) });
  if (over(task)) goesOnIn(task.taskId, next.taskId);
  await openChat(api, next.taskId);
  if (api.state.open === next.taskId) beginsWith(api, "A new chat from here. The old one stays as it is.", turns, task.taskId);
  await refresh(api);
}
/** A finished chat can go on in a new one: with its steps where its menu offers that as well, else with its words. */
export const canGoOn = ({ task, turns, readOnly }) => !readOnly && canMove(task) && !task.trial && !task.queue && !task.continuedBy && turns.length > 0;
function goOnNew(_, __, api) {
  const view = now(api.state);
  return !wordsOnly(view.turns) && controls(view).some(([name]) => name === "fork") ? forkWhole(api) : copyOn(api, view.turns);
}

/** An own question once more, to change it. It stands in the message box until the person sends it, and only then AMC copies
 *  what stood before it into a new chat. `typed`: what stood in the box before. */
async function changeQuestion(index, _, api) {
  const view = now(api.state);
  if (!canChange(view, Number(index))) return;
  if (over(view.task)) return changeInNew(api, view, Number(index));
  const { you, files: names, pictures, n } = view.turns[index], files = filesOf(view.turns[index], view.task);
  const before = api.state.change?.typed ?? field().value, typed = [you, before].filter(Boolean).join("\n\n");
  write(typed);
  keepDraft(api.state.open, typed);
  api.draw({ typed, change: { n, typed: before, lost: files === null && names.length + pictures.length > 0 }, files: files ?? api.state.files });
  field().focus();
  field().setSelectionRange(you.length, you.length);
  api.say("Change your question and send it. The old chat stays as it is.");
}
/** A finished chat takes no words any more, so the question stands in the message box of a new one. */
async function changeInNew(api, { task, turns }, index) {
  const { you, n } = turns[index], { open } = api.state;
  if (n > 1) await copyOn(api, turns.slice(0, index), n - 1);
  else {
    const ai = known(task), tune = await carried(task, ai).catch(() => ({}));
    await openChat(api, "new");
    if (api.state.open === "new" && !api.state.chat) api.draw({ ai, tune, web: onWeb(task) });
  }
  if (api.state.open === open || !field()) return;
  bringWords(api, you);
  field().focus();
}
function leaveQuestion(_, __, api) {
  const { typed } = api.state.change;
  write(typed);
  keepDraft(api.state.open, typed);
  api.draw({ typed, change: null, files: [] });
  field().focus();
}

/* ---- what AMC knew about the person, and the one question ---- */

const styleLine = (style) => WAYS[style] && html`<div class="c-line"><span>You chose ${WAYS[style]}.</span>${btn("All settings", { to: "./settings#told", quiet: true })}</div>`;
function toldLine(api) {
  const { turns } = now(api.state), last = turns.length - 1;
  return last >= 0 && canTell(api, turns[last]) && line("evidence", "What was this AI told?", { act: "told", val: last, text: "Every part, and who wrote it" });
}
const usedBox = (_, button, api) => menu(api, button, "What the AI knew about you", html`${api.state.used.map(({ id, kind, text }) =>
  html`<div class="c-line"><span>${text ?? "The words of this line were deleted."}</span>${
    ["text", "way"].includes(kind) ? btn("Change it", { to: kind === "way" ? "./about-you#v-way" : "./about-you", quiet: true }) : btn("Forget", { act: "forget", val: id, quiet: true })}</div>`)}${styleLine(api.state.chat?.task.settings?.["chat.style"])}${toldLine(api)}`);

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
    button: "Delete it", done: "The chat is deleted. AMC signed a note of it, without the words."
  },
  end: {
    line: "End it", small: "Its words go for good", title: "End this private chat?",
    button: "End it", done: "The private chat has ended, and its words are gone. AMC signed a note of it, without the words."
  },
  archive: {
    line: "Close for good", small: "It ends. You can still read it", title: "Close this chat for good?",
    text: "Nobody can write in this chat again. You can still read it under “Put away”. AMC keeps its words in the record on this computer.",
    button: "Close it for good", done: "The chat is closed for good. It stands under “Put away”."
  }
};
/** A chat that used a folder has a record of real work. Its words cannot go. */
const canDelete = ({ sorted, chat: { task } }) => canForget(sorted) && !task.helperId && task.tools === "none";
/** "Put it away" and the way back. The box closes nothing: a new message brings the chat back. */
const awayLine = (state, task) => (isAway(task, state) ? line("back", "Bring it back", { act: "bring-back", val: task.taskId, text: "Into the list" })
  : line("folder", "Put it away", { act: "put-away", val: task.taskId, text: "A new message brings it back" }));

const pinLine = ({ sorted }, { taskId }) => { const on = isPinned({ taskId }, sorted); return line("pin", on ? "Take the pin off" : "Pin it to the top", { act: "pin", val: taskId, text: on ? "Back to its place in the list" : "It stays at the top of the list" }); };

/** What the chat cost until now. Tokens are the pieces in which an AI counts words, so they stand there in Pro only. AMC gives
 *  the two counts as they were reported and never adds them. */
function soFar(task, sum, events) {
  const cost = sumOf(sum), counts = usageFacts(task), count = (field) => (counts.usage.totals[field].observedTokens ?? 0).toLocaleString("en-GB");
  const tokens = counts && `${counts.usage.status === "partial" ? "At least " : ""}${count("inputTokens")} tokens in, ${count("outputTokens")} out`;
  return (cost || tokens) && html`<p class="c-sum${!cost && html` pro`}">This chat so far${turnsOf(events, task).some(sentHelpers) && ", without its helpers"}: ${cost && `${cost}. `}${tokens && html`<span class="pro">${tokens}.</span>`}</p>`;
}

function chatMenu(_, button, api) {
  const { task } = api.state.chat, away = !task.trial && !task.archived && awayLine(api.state, task);
  const out = way => line("close", GONE[way].line, { act: "gone", val: way, text: GONE[way].small });
  menu(api, button, nameNow(api), html`${soFar(task, api.state.sum, api.state.chat.events)}${!task.trial && canMove(task) && line("edit", "Give it another name", { act: "name" })}${line("plus", "Open in a new window", { act: "beside" })}
    ${!task.trial && task.memory && line("memory", "What the AI remembers", { act: "memory" })}${canShorten(api.state, task) && line("list", "Shorten now", { act: "shorten", text: "The AI writes a short form, and you choose" })}
    ${!task.trial && !task.archived && pinLine(api.state, task)}${!task.trial && !task.archived && projectLine(api.state, task)}${!task.trial && !api.state.can.demo && !isPrivate({ task }) && line("agents", "Make an agent from this chat", { act: "agent-make" })}${canUnread(api.state) && line("chat", "Mark as unread", { act: "mark-unread", val: task.taskId, text: "It gets a dot in the list" })}${line("search", "Find words in this chat", { act: "find-words", text: keyWords("find-words") || undefined })}${!isPrivate({ task }) && line("copy", "Copy a link to this chat", { act: "copy-link", text: "Only you can open it" })}${line("save", "Save it as a file", { act: "save-chat" })}${
      !isPrivate({ task }) && canScript(now(api.state)) && line("computer", "Do this from a script", { act: "script" })}${
      away}${task.trial || task.terminal || task.helperId ? "" : isPrivate({ task }) && canDelete(api.state) ? out(task.sessionId ? "end" : "archive")
        : withWork(task) || api.state.work ? html`${recordMenu(now(api.state))}${canDelete(api.state) && !task.queue && task.sessionId && out("forget")}`
          : html`${!task.archived && out("archive")}${canDelete(api.state) && out("forget")}`}`, "c-right", true);
}

const nameBox = (_, __, api) => api.show(html`<h2 tabindex="-1">Another name for this chat</h2><form class="c-name" data-act="rename">
  <label for="c-new-name">Name</label><input id="c-new-name" data-named autofocus maxlength="80" autocomplete="off" value="${nameNow(api)}">
  <div class="actions">${btn("Keep this name", { act: "rename", go: true })}</div></form>
  <button type="button" class="icon-btn pop-x" data-act="amc-shut" aria-label="Close">${
    ico("close")}</button>`, { label: "Another name for this chat", look: "ask" });

async function keepName(_, __, api) {
  const { chat, chats } = api.state, task = await rename(chat.task, document.getElementById("c-new-name").value.trim());
  api.shut();
  api.draw({ chat: { ...chat, task }, chats: chats.map((one) => (one.taskId === task.taskId ? task : one)), fresh: false });
}

/** AMC says why a chat cannot be deleted, and which chats keep the same words. The page adds nothing to it. */
const whyNot = (error) => (error?.code?.startsWith("NATIVE_DELETE_") ? error.message : null);

/** A chat that ended has no place in the list. Its project stays as long as its words do: `amc usage --by project` counts it. */
export const NO_MARKS = { away: null, pinned: null, seen: null, back: null };

async function gone(way, _, api) {
  if (mustUncover()) return; // the question can name other chats, and nobody could say yes to it now
  const { title, button } = GONE[way];
  const { taskId } = api.state.chat.task;
  const days = chosen("list.words-go-after"), goes = way === "archive" && Number(days) > 0 && api.state.sorted && !api.state.sorted.here;
  let text = goes ? `Nobody can write in this chat again. You can still read it under “Put away”. After ${days} days AMC deletes its words, as you chose in the settings.` : GONE[way].text;
  if (way !== "archive") {
    api.ask(title, "One moment. AMC looks whether it can delete this chat.", "");
    try { ({ question: text } = await askDeletion(taskId)); }
    catch (error) {
      const why = whyNot(error);
      api.shut();
      if (why === null) throw error;
      api.ask("AMC keeps this chat", why, btn("Close", { act: "amc-shut" }));
      return;
    }
    if (api.state.chat.task?.taskId !== taskId) return; // another chat is open now, and the question was not about it
  }
  api.ask(title, text, html`${btn("Keep it", { act: "amc-shut" })}${btn(button, { act: "gone-yes", val: way, cls: "stop" })}`);
}

/** Why AMC keeps a chat in the list. */
const NEVER_ENDED = "Its last question never came to an end, and AMC keeps such a chat in sight.";
const STAYS = { CHAT_MOVED_ON: "It went on in the meantime, so AMC left it as it is.", NATIVE_ARCHIVE_UNCERTAIN: NEVER_ENDED, NATIVE_NO_SESSION: NEVER_ENDED,
  NATIVE_ARCHIVE_NOT_CLOSED: "AMC could not close it. Try again in a moment." };
/** Why a chat stays as it is, in words for a person. */
export const stays = (error) => whyNot(error) ?? STAYS[error?.code] ?? "AMC did not answer. Open the chat to see how it is.";

async function goneYes(way, _, api) {
  const { task } = api.state.chat;
  let closed = task.archived;
  api.ask(GONE[way].title, "One moment. This can take some seconds.", "");
  try {
    if (!closed) await archive(task);
    closed = true;
    if (way !== "archive") {
      await deleteWords(task.taskId);
      dropList(task.taskId);
      keepDraft(task.taskId, "");
    }
  } catch (error) {
    if (way !== "archive" && closed) {
      const why = whyNot(error) ?? "AMC did not answer, so the words can be gone or still there. Open the chat to see.";
      await afterGone(api, way, task, `The chat is closed for good. ${why}`, task.archived ? 0 : 1, true);
      return;
    }
    api.shut();
    if (!STAYS[error?.code]) throw error;
    api.toast(`This chat stays in the list. ${STAYS[error.code]}`, { stay: true });
    return;
  }
  await afterGone(api, way, task, GONE[way].done, way === "archive" ? 1 : task.archived ? -1 : 0);
}

async function afterGone(api, way, { taskId }, words, closed, stay = false) {
  const { sorted } = api.state;
  api.shut();
  api.set({ archived: false, chats: api.state.chats.filter((one) => one.taskId !== taskId && !one.archived), sorted: { ...sorted, closed: sorted.closed + closed } });
  if (sorted.marks[taskId]) await keep(api, { [taskId]: { ...NO_MARKS, ...(way !== "archive" && { project: null }) } });
  // The person can have closed the box and opened another chat while AMC was at work.
  if (api.state.chat.task?.taskId === taskId) await openChat(api, nextOpen(api.state), "replaceState"); else api.draw({});
  api.toast(words, { stay });
}

export const acts = {
  wish: (name, _, api) => wish(api, WISHES[name], name === "again" ? null : `answers.${name}`),
  "say-in": (code, _, api) => wish(api, `Say it in ${LANGUAGES[code]}.`, `language.${code}`),
  "draw-it": drawIt,
  "go-on": (_, __, api) => ask(api, GO_ON),
  "go-on-new": goOnNew,
  "change-question": changeQuestion, "change-leave": leaveQuestion, copy: copyAnswer, more, language, page, save, branch, print: () => print(),
  used: usedBox, forget, yes, no,
  "copy-link": (_, __, api) => { api.shut(); return api.copy(new URL(`./chat${chatLocation(rawId(api.state.open))}`, location.href).href); },
  "chat-menu": chatMenu, name: nameBox, rename: keepName, script: scriptBox, "save-question": saveQuestion, gone, "gone-yes": goneYes,
  async "end-private"(id, _, api) {
    await openChat(api, id);
    if (api.state.open === id) await gone("end", _, api);
  }
};
