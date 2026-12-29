// The message bar: the field, what goes along with the words, who answers, and one line that says where the words go.
import { everyLine } from "./every.js";
import { wayOut, whyRefused } from "../look/parts/aiRules.js";
import { getCurrentUser } from "../api.js";
import { chosen } from "../choices.js";
import { fileReview, RESTS, setupProblem } from "./setup.js";
import { agent, agentName } from "./taskAddress.js";
import { html } from "../look/html.js";
import { ico } from "../look/icons.js";
import { sendWords, sends } from "../look/keys.js";
import { goesTo, madeUp, modelOf, nameOf, offerOf, PDF, pickName, whyOlder } from "./ais.js";
import { payWords } from "./aiFacts.js";
import { ring } from "./memory.js";
import { codex, scope } from "./programView.js";
import { hasWay, underField, wayPill, wayWords } from "./ways.js";
import { nameOfServer } from "./serverNames.js";
import { missing, theirNames } from "./servers.js";
import { growsLong, newRules } from "./whole.js";
import { withoutPrivate } from "./private.js";
import { readingLine } from "./menus.js";
import { aboutScans } from "./officeFile.js";
import { pageCard, pageWords } from "./pages.js";
import { ownPicture } from "./pictures.js";
import { surfacesPill } from "./surfaces/dock.js";
import { busyButtons, busyLine, moveList, waitingList } from "./waiting.js";
import { changesLink } from "./workView.js";

const TALLEST = 200; // pixels, as in chat.css
export const field = () => document.getElementById("c-in");

/* ---- words that wait: they survive a new chat, a reload and a sign-in, in this window only ---- */

/** One name for each person, workspace, agent and chat. `kind`: what is kept under it. `page`: the address of the page that keeps it. */
export function windowKey(kind, open, page = globalThis.location?.pathname) {
  const me = getCurrentUser();
  if (!me?.userId || !globalThis.location) return null; // the bar can also be drawn without a window
  const owner = me.thisComputer ? me.issuedTs : me.createdTs;
  return JSON.stringify([kind, page, me.userId, owner, agent(), open]);
}
const key = (open, page) => windowKey("amc-chat-draft", open, page);
export function draft(open, page) {
  try {
    const id = key(open, page);
    return id ? sessionStorage.getItem(id) ?? "" : "";
  } catch {
    return ""; // no storage in this window
  }
}
const copies = new Map(); // the copy that takes the place of a chat, by the number of that chat, until the copy stands open here
/** `page`: the address of the chat page, for another page that leaves words there. */
export function keepDraft(open, text, page) {
  if (copies.has(open)) keepDraft(copies.get(open), text, page);
  try {
    const id = key(open, page);
    if (!id) return;
    if (text) sessionStorage.setItem(id, text); else sessionStorage.removeItem(id);
  } catch {
    // The words still stand in the field.
  }
}

/* ---- words that go along: a chat that goes on in a copy, or that ended, has no place for them any more ---- */

/** Two texts for one field: what stood there first, an empty line, and what comes now. The same words stand there once. */
const both = (there, words) => (`\n\n${there}\n\n`.includes(`\n\n${words}\n\n`) ? there : [there, words].filter(Boolean).join("\n\n"));
/** AMC made a copy of a chat. What stands in that chat, and what the person still types there, is the draft of the copy too: so the words are there however it opens. */
export function goesOnIn(open, copy) {
  copies.set(open, copy);
  keepDraft(open, draft(open));
}
/** What stands in one chat, and the messages that wait there, go to another one. */
export function moveWords(from, to) {
  keepDraft(to, both(draft(to), draft(from)));
  keepDraft(from, "");
  moveList(from, to);
}
/** A chat opens. The words of the chat that goes on in it come along. `before`: the one that stood open. It says this itself after a reload, or when another window copied it. */
export function wordsAlong(id, before) {
  for (const [old, copy] of copies) if (copy === id) { copies.delete(old); moveWords(old, id); }
  if (before?.continuedBy === id) moveWords(before.taskId, id);
}
/** Words come into the chat that stands open now. */
export function bringWords(api, words) {
  const typed = both(field()?.value ?? "", words);
  write(typed);
  keepDraft(api.state.open, typed);
  api.set({ typed });
}
/** Puts words into the field. Its start value stays empty: so the frame takes them for typed words, and keeps them when it
 *  draws the page again. An empty field carries nothing on. */
export function write(text) {
  const box = field();
  if (!box) return;
  box.defaultValue = "";
  box.value = text;
  grow(box);
}

/* ---- drawing ---- */

const chip = ({ name, type, mimeType, own, made }, index) => html`<li>${type === "image" && mimeType !== PDF ? ownPicture(own) : ico("file", 18)}<span>${name}${made && html`<small>${made}</small>`}</span>
  <button type="button" class="c-x"  data-act="drop" data-val="${index}" aria-label="Take ${name} out">${ico("close", 16)}</button></li>`;

/** `off`: why it cannot be pressed now. */
export const pill = (act, name, label, { icon, cls = "", off = "" } = {}) => html`<button type="button" class="c-pill ${cls}" data-act="${act}"
  aria-label="${label}"${off && html` disabled title="${off}"`}>${
  icon && ico(icon, 20)}<span>${name}</span>${ico("down", 16)}</button>`;

/** The way to the settings of the chat. It says the level that somebody chose, and carries a dot for another choice.
 *  No aria-label: the open box finds its button again by that (look/boxes.js), and the level changes under it. */
const tuneButton = ({ tune, level = "", task, servers }) => html`<button type="button" class="${level ? "c-pill" : `c-round${Object.keys(withoutPrivate(tune)).length > 0 || !task && servers ? " on" : ""}`}" data-act="tune">${ico("sliders", level ? 20 : 22)}<span class="sr">How the AI works in this chat${level && ":"}</span>${level ? html`<span>${level}</span>` : html`<span class="c-word"> Tune</span>`}</button>`;

const round = (busy, stopping, blocked) => (busy
  ? html`<button type="button" id="nativeTaskCancel" class="c-send stop" data-act="stop" aria-label="Stop"${stopping && html` disabled`}><i></i></button>`
  : html`<button class="c-send" id="nativeTaskSubmit"${blocked && html` title="Requires OPERATOR or OWNER and a ready chat"`} aria-label="Send"${blocked && html` disabled`}>${ico("send", 24)}</button>`);

/** What stands under the field: where the next words go, and what the AI may use. */
function line(view) {
  if (!view.ai) return "Write first. Then you choose which AI answers.";
  if (view.task?.copyGone) return "You can still read this chat."; // setupProblem says why it does not go on
  const may = [view.folder && (view.folderCopy ? `${view.folderCopy}, a copy of the folder` : "the folder of this workspace"), view.mcp && theirNames(view.mcp)].filter(Boolean).join(" and ");
  const whose = view.agent && agentName(view.agent, view.agents);
  return [whose && !view.task?.rulesOut && `The rules of ${whose} count here.`, view.setup && `Set-up: ${view.setup.name}.`, view.web ? "It may search the web." : may && underField(view, may), view.folderCopy && "It runs no commands, tool programs or helpers there.", view.mcp && missing(view.mcp), goesTo(view.ai)].filter(Boolean).join(" ");
}
/** What it may use, on the button and in "More": a folder, a copy of it, the web, tool programs, or only this chat. */
export function allowed({ folder, folderCopy, web, mcp }) {
  if (folderCopy) return { icon: "copy", name: "A copy", says: `${folderCopy}, a copy of the folder` };
  if (folder) return { icon: "folder", name: "A folder", says: "a folder" };
  if (web) return { icon: "globe", name: "The web", says: "the web" };
  if (!mcp?.names.length) return { icon: "chat", name: "Only this chat", says: "only this chat" };
  const name = mcp.names.length === 1 ? nameOfServer(mcp.names[0]) : `${mcp.names.length} tool programs`;
  return { icon: "connections", name: "No folder", says: `this chat and ${name}` };
}

/** So many letters have room beside each other under the field. The edges and the mark of a button take the room of six. */
const LETTERS = 66;
const crowded = (names) => names.join("").length + 6 * names.length > LETTERS;
/** Which buttons stand in "More" now, for bar.css: none, what is needed less, or also how hard the AI thinks. With room left, the
 *  sliders have their word beside them. */
function tight(view, use, who) {
  const names = (tune) => [who, tune, ...(hasWay(view) ? [wayWords(view)] : [])], now = names(view.level ?? "");
  return crowded([...now, use]) ? crowded(now) ? " is-tight is-full" : " is-tight" : crowded([...names("Tune"), use]) ? "" : " has-room";
}

/** A plan stands in front of the person and has no answer yet. */
export const plansOpen = ({ task, declined }) => Boolean(task?.handed?.kind === "plan" && !task.handed.unconfirmed && !task.handed.answered && declined !== task.handed.turn);

/** What the empty field says. `reply`: a plan waits, and the next words change it. */
const hint = (ai, reply) => reply ? "What should be different?" : `Ask ${!ai || madeUp(ai) ? "anything" : nameOf(ai)}${ai?.helperId ? "" : ", or type / for more"}`;

/** Whether the browser marks spelling mistakes (keys.spelling). Without a choice the browser does what it always does. */
function spelling() {
  const how = chosen("keys.spelling");
  return how === "on" ? html` spellcheck="true"` : how === "off" && html` spellcheck="false"`;
}

/** Above the field while the person changes an earlier question (answers.js). In a folder the files stay as they are now. */
const changing = ({ change, task, folder }) => change && html`<div class="c-waiting" role="group" aria-label="You change an earlier question"><p><strong>You change question ${change.n}</strong>
  <span>${change.n === 1 ? "It begins a new chat" : "What stands before it goes into a new chat"}. ${folder ? html`This chat stays as it is, and so do the files in the folder. <a class="link" href="${changesLink(task)}">Put changes back</a>` : "This chat stays as it is."}${change.lost && " Add the file again: AMC does not keep files for a second try."}</span></p>
  <button type="button" class="c-act" data-act="change-leave">Leave it as it was</button></div>`;

/**
 * @param {object} now { typed, ai, busy, stopping, folder, files }
 * @param {boolean} big the main thing on the page: a new chat
 */
export const bar = (view, big) => {
  const { typed, ai, task, busy, stopping, folder, files, programs, submitting, settings } = view;
  const problem = !ai?.helperId && setupProblem(view), ready = !problem || problem === RESTS, offer = problem && offerOf(view.can, ai);
  const badFiles = files.some(file => file.type && !view.can?.providers?.find(p => p.id === ai?.provider)
    ?.input?.[file.type === "image" ? "imageMimeTypes" : "audioMimeTypes"]?.includes(file.mimeType));
  const queues = busy && !ai?.helperId && !view.readOnly, use = allowed(view), who = ai ? pickName(ai) : "Choose an AI";
  return html`<form class="c-bar pane" data-act="send"${
  big && html` data-lamp="1.15"`}>${!ai?.helperId && waitingList(view)}${everyLine(view)}${changing(view) || growsLong(view)}
  <label class="sr" for="c-in">Your message</label>
  <textarea id="c-in" name="message" rows="${big ? 2 : 1}" placeholder="${hint(ai, !busy && view.way === "plan" && plansOpen(view))}"${spelling()}>${typed}</textarea>
  ${files.length > 0 && html`<ul class="c-files" id="nativeTaskAttachmentList" aria-label="Goes along">${files.map(chip)}</ul>`}${aboutScans(files).map((said) => html`<p class="c-goes">${said}</p>`)}
  ${files.some(({ mimeType }) => mimeType === PDF) && html`<p class="c-goes">The AI reads each page as words and as a picture. A page can cost 1,500 to 3,000 tokens, again with each step. The whole file goes out, also its author and title.</p>`}
  ${pageWords(files)}<div id="c-page">${pageCard(view)}</div>
  <p class="c-reading-files" id="c-reading" role="status"${!readingLine(view.open) && html` hidden`}>${readingLine(view.open)}</p>
  ${files.length > 0 && (view.work || folder) && html`<div id="c-review">${fileReview(view)}</div>`}
  ${queues && busyButtons(view)}
  <div class="c-tools${!ai?.helperId && tight(view, use.name, who)}"><button type="button" class="c-round" data-act="add" aria-label="${ai?.helperId ? "What Codex can use" : "Add a file, a picture or a skill"}">${
    ico("plus", 22)}</button>
    ${surfacesPill}
    ${ai?.helperId ? html`<i></i>` : html`${pill("may", use.name, `What it may use: ${use.says}`, { icon: use.icon })}
    ${hasWay(view) && wayPill(view)}
    ${tuneButton(view)}<button type="button" class="c-round c-more" data-act="bar-more" aria-label="More for your message">${ico("more", 22)}</button><i></i>`}
    ${task?.helperId || submitting ? html`<span class="c-pill who">${modelOf(ai)}</span>` : pill("who", who, `Which AI answers: ${ai ? who : "none yet"}`, { cls: "who" })}${
    submitting ? html`<span role="status">Sending…</span>` : round(busy, stopping, !ready || badFiles)}</div>
  ${!ai?.helperId && html`<label class="sr" for="c-file">Attach files or pictures</label><input type="file" id="c-file" name="attachments" multiple hidden${settings?.detached && html` disabled`}>`}<div class="c-under"><p class="c-goes">${ai?.helperId
    ? codex(programs)?.reason || programs?.words?.payer || programs?.notice || scope(programs) : queues ? busyLine(view) : `${line(view)} ${task ? "" : whyOlder(view.can, ai)}`.trim()}${big && !ai?.helperId && ` ${payWords(ai, view.can)}`}${!queues && sendWords() && ` ${sendWords()}`}</p>${ring(task)}</div>${newRules(view) || ready && !busy && task?.pausedByPerson && html`<p class="c-goes">You paused this chat. It goes on when you send a message.</p>` || problem && html`<p class="c-goes" id="roleGateNote"><span id="nativeTaskErrorText">${problem}</span> ${problem === whyRefused(offer) && wayOut(offer, view.can.owner)}</p>`}
    ${settings?.detached && html`<p>AMC will keep working after you leave.</p>`}</form>`;
};

/* ---- typing ---- */

/** The field grows with its words. Browsers that know `field-sizing` do it by themselves. */
export function grow(box) {
  if (!box || CSS.supports("field-sizing", "content")) return;
  box.style.height = "auto";
  box.style.height = `${Math.min(box.scrollHeight, TALLEST)}px`;
}

/** What Enter does is a choice of the person (look/keys.js). A key press while a word is being composed never sends. The other way
 *  to send leaves a mark on the form, which counts while an AI works (waiting.js). */
export function sendOnEnter(event) {
  const { form, value } = event.currentTarget, way = sends(event, value, chosen("keys.send"));
  if (!way) return;
  event.preventDefault();
  if (event.repeat) return;
  if (way === "other") form.dataset.other = "";
  form.requestSubmit();
}
