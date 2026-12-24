// Reading a long answer: go along with new words, ask about a passage, and have an answer read aloud. The voice is one of
// this computer (localService). A voice of the web would send the answer away, so AMC never takes one.
import { keepChoices } from "../api.js";
import { chosen } from "../choices.js";
import { fill, html } from "../look/html.js";
import { btn, line } from "../look/kit.js";
import { field, keepDraft, write } from "./bar.js";
import { now } from "./flow.js";
import { menu, seekField } from "./menus.js";
import { answerText } from "./talk.js";

const MOST = 2000, EDGE = 34, FAST_READ = 1000; // letters, pixels that fade out at the end, milliseconds
const NO_VOICE = "This computer has no voice of its own. AMC does not send an answer away to have it read.";
const button = (act) => document.querySelector(`.c-reading [data-act="${act}"]`);

/** Between the conversation and the message bar. It takes no height, so nothing moves when a button comes. */
export const readingButtons = () => html`<div class="c-reading">${btn("To the newest line", { act: "newest", icon: "down" })}${
  btn("Ask about these words", { act: "quote", icon: "chat" })}${btn("Stop reading", { act: "silence", icon: "stopped" })}</div>`;

/* ---- new words ---- */

/** How far the end of the words that are being written stands below the window. 0 or less: it is in sight. */
function below() {
  const area = document.querySelector(".c-scroll"), words = document.getElementById("c-live");
  return area && words?.textContent ? Math.ceil(words.getBoundingClientRect().bottom - area.getBoundingClientRect().bottom + EDGE) : 0;
}
const toNewest = () => { document.querySelector(".c-scroll")?.scrollBy({ top: below(), behavior: "instant" }); };

let shownChat = "", goes = true, stood = 0, answering = ""; // whether the reader goes along, where the page stood, and for which answer
/** Puts new words on the page. Who goes along sees the end of them when the settings say so. */
export function along(put) {
  put();
  if (goes && chosen("look.follow") === "follow" && below() > 0) toNewest();
  showNewest();
}
/** Who scrolls up stays there. Back at the end the page goes along again. */
function moved({ target: { scrollTop } }) {
  if (below() <= 0) goes = true;
  else if (scrollTop < stood) goes = false;
  stood = scrollTop;
  showNewest();
}
function showNewest() {
  const newest = button("newest");
  if (newest) newest.hidden = below() <= 0 || Boolean(document.querySelector('[data-act="latest"]')); // work has a button for it
}

/* ---- a question about a passage ---- */

let marked = "", mark = null; // the marked words, and where they stand: { open, at, from, to, words } in letters of the answer
const answers = () => [...document.querySelectorAll(".c-scroll .c-text")];
/** The words that the person marked, when they stand in one answer. */
function markedWords() {
  const picked = getSelection();
  mark = null;
  if (!picked || picked.isCollapsed || picked.rangeCount === 0 || !field()) return "";
  const range = picked.getRangeAt(0), at = range.commonAncestorContainer, answer = (at.nodeType === Node.ELEMENT_NODE ? at : at.parentElement)?.closest(".c-scroll .c-text");
  if (!answer) return "";
  const before = document.createRange();
  before.setStart(answer, 0);
  before.setEnd(range.startContainer, range.startOffset);
  const from = before.toString().length;
  mark = { open: shownChat, at: answers().indexOf(answer), from, to: from + range.toString().length, words: range.toString() };
  return picked.toString().trim();
}
/** A new drawing of the page takes the mark away, for example when the price of the answer comes. It is put back on the same words. */
function markAgain() {
  const answer = mark?.open === shownChat && getSelection()?.isCollapsed !== false ? answers()[mark.at] : null;
  if (!answer) return;
  const range = document.createRange(), texts = document.createTreeWalker(answer, NodeFilter.SHOW_TEXT);
  let left = mark.from, started = false;
  for (let end = mark.to; texts.nextNode(); end -= texts.currentNode.length) {
    const { currentNode: text } = texts, { length } = text;
    if (!started && left < length) { range.setStart(text, left); started = true; }
    if (started && end <= length) {
      range.setEnd(text, end);
      if (range.toString() !== mark.words) return;
      getSelection().removeAllRanges();
      getSelection().addRange(range);
      return;
    }
    left -= length;
  }
}
function showQuote() {
  marked = markedWords();
  const quote = button("quote");
  if (quote) quote.hidden = !marked;
}

function quote(_, __, api) {
  if (!marked) return undefined;
  if (marked.length > MOST) return api.toast("Mark a shorter passage.");
  const box = field(), before = box.value.trimEnd(), lines = marked.replace(/\n{3,}/g, "\n\n").split("\n").map((one) => (one.trim() ? `> ${one}` : ">"));
  const text = `${before ? `${before}\n\n` : ""}${lines.join("\n")}\n\n`;
  getSelection()?.removeAllRanges();
  mark = null;
  write(text);
  keepDraft(api.state.open, text);
  api.set({ typed: text });
  box.focus();
  box.setSelectionRange(text.length, text.length);
  box.scrollTop = box.scrollHeight;
  return undefined;
}

/* ---- an answer read aloud ---- */

let aloud = null; // { open }: the chat whose answer is read now

export function silence() {
  if (!aloud) return;
  aloud = null;
  speechSynthesis.cancel();
  showSilence();
}
function showSilence() {
  const stop = button("silence");
  if (stop) stop.hidden = !aloud;
}

/** The voices of this computer, those for the language of the browser first. Some browsers need a moment for the list. */
async function voices() {
  if (!globalThis.speechSynthesis) return [];
  if (speechSynthesis.getVoices().length === 0) {
    await new Promise((ready) => {
      speechSynthesis.addEventListener("voiceschanged", ready, { once: true });
      setTimeout(ready, FAST_READ);
    });
  }
  const own = navigator.language.slice(0, 2), other = ({ lang }) => Number(!lang.toLowerCase().startsWith(own));
  return speechSynthesis.getVoices().filter(({ localService }) => localService === true)
    .sort((one, two) => other(one) - other(two) || Number(two.default) - Number(one.default));
}

/** An answer in the pieces in which a person reads it. Code and tables are left out, and the voice says so. */
function pieces(turn, plain) {
  if (plain) return turn.say.split(/\n{2,}/).filter((one) => one.trim());
  const sheet = document.createElement("template");
  fill(sheet, answerText(turn));
  return [...sheet.content.children].flatMap((part) => {
    if (part.matches(".w-code") || part.querySelector(".w-code")) return "A piece of code is left out.";
    if (part.matches(".w-sheet") || part.querySelector(".w-sheet")) return "A table is left out.";
    return (part.matches("ul, ol") ? [...part.children] : [part]).map((one) => one.textContent.trim());
  }).filter(Boolean);
}

async function read(index, _, api) {
  api.shut();
  const { open } = api.state, turn = now(api.state).turns[index], all = await voices();
  if (api.state.open !== open || api.state.signedOut) return undefined;
  if (all.length === 0) return api.toast(NO_VOICE, { stay: true });
  silence();
  const mine = { open }, voice = all.find(({ name }) => name === chosen("look.voice")) ?? all[0], parts = pieces(turn, Boolean(api.state.ai?.helperId));
  const over = () => { if (aloud === mine) silence(); };
  aloud = mine;
  for (const [at, text] of parts.entries()) {
    const part = Object.assign(new SpeechSynthesisUtterance(text), { voice, lang: voice.lang, rate: chosen("look.voice-speed") ?? 1 });
    if (at === parts.length - 1) part.addEventListener("end", over);
    part.addEventListener("error", () => {
      if (aloud !== mine) return; // AMC stopped it
      over();
      api.toast("The voice stopped. Choose “Read it aloud” to start again.");
    });
    speechSynthesis.speak(part);
  }
  showSilence();
  return undefined;
}

async function choose(index, _, api) {
  const all = await voices();
  if (all.length === 0) return api.toast(NO_VOICE, { stay: true });
  const used = all.find(({ name }) => name === chosen("look.voice")) ?? all[0];
  return menu(api, document.querySelector(`[data-act="more"][data-val="${index}"]`), "Which voice?", html`${all.length > 12 && seekField()}${all.map((voice) =>
    line("person", voice.name, { act: "voice", val: `${index} ${voice.name}`, text: voice.lang, on: voice === used, cls: "c-offer" }))}`);
}
async function take(named, _, api) {
  const cut = named.indexOf(" ");
  await keepChoices({ "look.voice": named.slice(cut + 1) });
  return read(Number(named.slice(0, cut)), _, api);
}

/** The lines in "More" at an answer. */
export const aloudLines = (index) => html`${aloud ? line("stopped", "Stop reading", { act: "silence" })
  : line("person", "Read it aloud", { act: "aloud", val: index, text: "With a voice of this computer" })}${
  line("list", "Choose the voice", { act: "voices", val: index, cls: "pro" })}`;

/** After every drawing: the buttons as they were, and no voice for a chat that the person left. */
export function reading(api) {
  if (aloud && aloud.open !== api.state.open) silence();
  const area = document.querySelector(".c-scroll"), of = `${api.state.open} ${now(api.state).turns.length}`;
  if (of !== answering) goes = true;
  answering = of;
  stood = area?.scrollTop ?? 0;
  area?.addEventListener("scroll", moved, { passive: true });
  along(() => undefined);
  shownChat = api.state.open;
  markAgain();
  showQuote();
  showSilence();
}

/** Once for the page. */
export function startReading(signal) {
  document.addEventListener("selectionchange", showQuote, { signal });
  // A press on the button would take the mark away before the press counts.
  document.addEventListener("mousedown", (event) => { if (event.target.closest?.('[data-act="quote"]')) event.preventDefault(); }, { signal });
}

export const readingActs = {
  newest: toNewest, quote, aloud: read, voices: choose, voice: take,
  silence(_, __, api) { api.shut(); silence(); }
};
