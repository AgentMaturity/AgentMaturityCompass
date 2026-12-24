// The message bar: the field, what goes along with the words, who answers, and one line that says where the words go.
import { allow, refused } from "../look/parts/aiRules.js";
import { getCurrentUser } from "../api.js";
import { fileReview, RESTS, setupProblem } from "./setup.js";
import { agent } from "./taskAddress.js";
import { html } from "../look/html.js";
import { ico } from "../look/icons.js";
import { goesTo, madeUp, modelOf, nameOf } from "./ais.js";
import { codex, scope } from "./programView.js";

const TALLEST = 200; // pixels, as in chat.css
export const field = () => document.getElementById("c-in");

/* ---- words that wait: they survive a new chat, a reload and a sign-in, in this window only ---- */

function key(open) {
  const me = getCurrentUser();
  if (!me?.userId) return null;
  const owner = me.thisComputer ? me.issuedTs : me.createdTs;
  return JSON.stringify(["amc-chat-draft", location.pathname, me.userId, owner, agent(), open]);
}
export function draft(open) {
  try {
    const id = key(open);
    return id ? sessionStorage.getItem(id) ?? "" : "";
  } catch {
    return ""; // no storage in this window
  }
}
export function keepDraft(open, text) {
  try {
    const id = key(open);
    if (!id) return;
    if (text) sessionStorage.setItem(id, text); else sessionStorage.removeItem(id);
  } catch {
    // The words still stand in the field.
  }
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

const chip = ({ name, type }, index) => html`<li>${ico(type === "image" ? "picture" : "file", 18)}<span>${name}</span>
  <button type="button" class="c-x"  data-act="drop" data-val="${index}" aria-label="Take ${name} out">${ico("close", 16)}</button></li>`;

const pill = (act, name, label, { icon, cls = "" } = {}) => html`<button type="button" class="c-pill ${cls}" data-act="${act}"
  aria-label="${label}">${
  icon && ico(icon, 20)}<span>${name}</span>${ico("down", 16)}</button>`;

const round = (busy, stopping, blocked) => (busy
  ? html`<button type="button" id="nativeTaskCancel" class="c-send stop" data-act="stop" aria-label="Stop"${stopping && html` disabled`}><i></i></button>`
  : html`<button class="c-send" id="nativeTaskSubmit"${blocked && html` title="Requires OPERATOR or OWNER and a ready chat"`} aria-label="Send"${blocked && html` disabled`}>${ico("send", 24)}</button>`);

/** What stands under the field: where the next words go, and what the AI may use. */
const line = (ai, folder, web, way) => (!ai ? "Write first. Then you choose which AI answers."
  : `${web ? "It may search the web. " : folder && way ? "It only reads in the folder of this workspace and shows you a plan. " : folder ? "It may use the folder of this workspace, and asks before it changes something. " : ""}${goesTo(ai)}`);

/** A plan stands in front of the person and has no answer yet. */
export const plansOpen = ({ task, way, declined }) => Boolean(way && task?.handed?.kind === "plan" && !task.handed.unconfirmed && !task.handed.answered && declined !== task.handed.turn);

/** What the empty field says. A skill is offered where an owner has allowed one. */
const hint = (ai, skilled, reply) => reply ? "What should be different?" : `Ask ${!ai || madeUp(ai) ? "anything" : nameOf(ai)}${skilled ? ", or type / for a skill" : ""}`;

/**
 * @param {object} now { typed, ai, busy, stopping, folder, files, skilled }
 * @param {boolean} big the main thing on the page: a new chat
 */
export const bar = (view, big) => {
  const { typed, ai, task, busy, stopping, folder, files, skilled, programs, submitting, settings } = view;
  const problem = !ai?.helperId && setupProblem(view);
  const badFiles = files.some(file => file.type && !view.can?.providers?.find(p => p.id === ai?.provider)
    ?.input?.[file.type === "image" ? "imageMimeTypes" : "audioMimeTypes"]?.includes(file.mimeType));
  return html`<form class="c-bar pane" data-act="send"${
  big && html` data-lamp="1.15"`}>
  <label class="sr" for="c-in">Your message</label>
  <textarea id="c-in" name="message" rows="${big ? 2 : 1}" placeholder="${hint(ai, skilled && !ai?.helperId, !busy && plansOpen(view))}">${typed}</textarea>
  ${files.length > 0 && html`<ul class="c-files" id="nativeTaskAttachmentList" aria-label="Goes along">${files.map(chip)}</ul>`}
  ${files.length > 0 && (view.work || folder) && html`<div id="c-review">${fileReview(view)}</div>`}
  <div class="c-tools"><button type="button" class="c-round" data-act="add" aria-label="${ai?.helperId ? "What Codex can use" : "Add a file, a picture or a skill"}">${
    ico("plus", 22)}</button>
    ${ai?.helperId ? html`<i></i>` : html`${folder ? pill("may", "A folder", "What it may use: a folder", { icon: "folder" })
    : view.web ? pill("may", "The web", "What it may use: the web", { icon: "globe" })
    : pill("may", "Only this chat", "What it may use: only this chat", { icon: "chat" })}
    ${folder && html`<button type="button" class="c-pill" data-act="plan-first" aria-pressed="${view.way === "plan"}"${
    busy && html` disabled title="Send now goes to the answer that is being written, and that one keeps its way."`}>${ico("list", 20)}<span>Plan first</span></button>`}
    <button type="button" class="c-round${Object.keys(view.tune ?? {}).length > 0 ? " on" : ""}" data-act="tune" aria-label="How the AI works in this chat">${ico("sliders", 22)}</button><i></i>`}
    ${busy && task?.tools === "workspace" && !task.trial && !stopping && html`<button class="c-act" type="submit"
      ${(view.steering || view.stale) && html` disabled`}>Send now</button>`}
    ${task?.helperId || submitting ? html`<span class="c-pill who">${modelOf(ai)}</span>` : pill("who", ai ? modelOf(ai) : "Choose an AI", `Which AI answers: ${ai ? modelOf(ai) : "none yet"}`, { cls: "who" })}${
    submitting ? html`<span role="status">Sending…</span>` : round(busy, stopping, problem && problem !== RESTS || badFiles)}</div>
  ${!ai?.helperId && html`<label class="sr" for="c-file">Attach files or pictures</label><input type="file" id="c-file" name="attachments" multiple hidden${settings?.detached && html` disabled`}>`}<p class="c-goes">${ai?.helperId
    ? codex(programs)?.reason || programs?.words?.payer || programs?.notice || scope(programs) : line(ai, folder, view.web, view.way)}</p>${problem && html`<p class="c-goes" id="roleGateNote"><span id="nativeTaskErrorText">${problem}</span> ${problem === refused && allow(view.can.owner)}</p>`}
    ${settings?.detached && html`<p>AMC will keep working after you leave.</p>`}</form>`;
};

/* ---- typing ---- */

/** The field grows with its words. Browsers that know `field-sizing` do it by themselves. */
export function grow(box) {
  if (!box || CSS.supports("field-sizing", "content")) return;
  box.style.height = "auto";
  box.style.height = `${Math.min(box.scrollHeight, TALLEST)}px`;
}

/** Enter sends, Shift and Enter starts a new line. A key press while a word is being composed never sends. */
export function sendOnEnter(event) {
  // 229: Safari marks the Enter that ends a composed word in this way only.
  if (event.key !== "Enter" || event.shiftKey || event.isComposing || event.keyCode === 229) return;
  event.preventDefault();
  if (!event.repeat) event.currentTarget.form.requestSubmit();
}
