// The chat page: a person asks, an AI answers, and AMC keeps a record of both.
//
// This file loads the page, draws it and joins the presses. The parts stand in chat/: list.js the chats, talk.js the
// conversation, bar.js the message bar, fails.js what went wrong. ask.js sends a question, flow.js follows its answer.
// answers.js, two.js, menus.js, help.js and connect.js hold what the buttons do. Only server.js asks AMC.
import { acts as answerActs } from "./chat/answers.js";
import { ask, halt } from "./chat/ask.js";
import { bar, field, grow, keepDraft, sendOnEnter, write } from "./chat/bar.js";
import { connect, firstSend } from "./chat/connect.js";
import { followOpen, learnMore, leave, now, openChat, refresh, stateFor } from "./chat/flow.js";
import { acts as helpActs } from "./chat/help.js";
import { find, firstWords, list, nameOfChat } from "./chat/list.js";
import { acts as menuActs, hold, takeFiles } from "./chat/menus.js";
import { helper, leaveProgram, problem, programActs } from "./chat/program.js";
import { programProblem } from "./chat/programView.js";
import { allChats, canMove, checkVisit, discover, options, rawId, read, skills } from "./chat/server.js";
import { talk } from "./chat/talk.js";
import { alive, turnsOf } from "./chat/turns.js";
import { acts as twoActs, stop as stopSecond, twoAgain } from "./chat/two.js";
import { start } from "./look/frame.js";
import { html } from "./look/html.js";
import { ico } from "./look/icons.js";
import { cmd } from "./look/kit.js";
import { keepMyWork } from "./look/parts/account.js";
import { wayActs } from "./look/parts/ways.js";

const IDEAS = ["Explain what an AI agent is", "Write a short mail", "Plan my week"];
const NAMES_READ = 20; // chats whose first words are read for a name, where the server gives none

/* ---- loading ---- */

/** The chat of the address, else the last one, else a new one. */
function requested(chats) {
  const query = new URLSearchParams(location.search), id = query.get("chat");
  if (query.get("ai") === "codex") return "codex";
  if (!id) return chats[0]?.taskId ?? "new";
  const matches = chats.filter(task => rawId(task.taskId) === id);
  return (matches.find(task => task.taskId === history.state?.chat) ?? matches[0])?.taskId ?? id;
}

async function load() {
  const [can, { tasks, error }, programs] = await Promise.all([options(), allChats(person), discover(person)]);
  const chats = tasks.filter(alive).sort((one, two) => two.updatedAt - one.updatedAt);
  const id = requested(chats), open = chats.find(task => task.taskId === id);
  const state = { can, chats, programs, names: {}, listNotice: error?.code === "HISTORY_UNAVAILABLE"
    ? programProblem(error) : error && ![403, 404].includes(error.status) ? "AMC could not read your helper chats." : "" };
  if (!open && !["codex", "new"].includes(id)) {
    return { ...state, ...stateFor(state, null), notice: programProblem(error ?? { code: "CHAT_NOT_FOUND" }) };
  }
  try {
    const chat = open ? await read(open.taskId) : null;
    return { ...state, ...stateFor(state, chat), ...(id === "codex" && { ai: helper }),
      ...(chat && { names: { [open.taskId]: firstName(chat) } }) };
  } catch (error) {
    if (!open?.helperId) throw error;
    return { ...state, ...stateFor(state, null), notice: programProblem(error) };
  }
}

const firstName = ({ events, task }) => firstWords(turnsOf(events, task)[0]?.you ?? "");

/** Names for a server that gives none: the first words of each chat. They come one after the other, into the open list. */
async function learnNames(api) {
  for (const task of api.state.chats.slice(0, NAMES_READ)) {
    if (api.state.signedOut) return;
    if (canMove(task) || api.state.names[task.taskId]) continue;
    const name = await read(task.taskId).then(firstName).catch(() => "");
    if (api.state.signedOut) return;
    if (!name) continue;
    api.set({ names: { ...api.state.names, [task.taskId]: name } });
    for (const place of document.querySelectorAll(`.c-open[data-val="${task.taskId}"] strong`)) place.textContent = name;
  }
}

/* ---- drawing ---- */

/** "mira.ilic" is called Mira. A name for a role, like "owner", is no name of a person, and nor is "this-computer". */
function called({ username = "", thisComputer } = {}) {
  const first = thisComputer ? "" : username.split(/[._\-\s]/)[0];
  return /^\p{L}{2,}$/u.test(first) && !/^(?:owner|admin|user|operator|viewer|auditor|local|demo|test|root|amc|me)$/i.test(first)
    ? `, ${first[0].toUpperCase()}${first.slice(1)}` : "";
}

/** The way to the other chats, where the window has no room for their column. */
const toChats = html`<button type="button" class="c-act c-all" data-act="chats">${ico("list", 20)}<span>Chats</span></button>`;

const fresh = (view, me) => html`${view.chats.length > 0 && toChats}<div class="c-start">
  <h1>What do you need${called(me ?? {})}?</h1>${view.notice && html`<p role="alert">${view.notice}</p>`}${bar(view, true)}${keepMyWork(me)}
  <div class="pills c-ideas" role="group" aria-label="Ideas to start with">${IDEAS.map((idea) =>
    html`<button type="button" class="pill" data-act="idea" data-val="${idea}">${idea}</button>`)}</div>
  ${!view.ai?.helperId && cmd("amc chat", "The same in the terminal")}</div>`;

const menuButton = html`<button type="button" class="c-round" data-act="chat-menu" aria-label="Name, save or remove this chat">${
  ico("more", 22)}</button>`;
const conversation = (view, me) => html`<header class="c-head">${toChats}<h1>${
  view.task ? nameOfChat(view.task, view.names) : firstWords(view.turns[0].you)}</h1>${view.task && (view.task.helperId ? html`<button type="button" class="c-round" data-act="save-chat" aria-label="Save this chat as a file">${ico("save", 22)}</button>` : menuButton)}</header>
  <div class="c-scroll" tabindex="0" role="region" aria-label="Conversation">${talk(view)}</div>
  <div class="c-dock">${bar(view)}${keepMyWork(me)}${!view.ai?.helperId && cmd("amc chat", "The same in the terminal")}</div>`;

let person = null;
function render(state) {
  const view = now(state), isNew = view.turns.length === 0;
  return html`<div class="c-room${isNew && " is-new"}"><aside class="c-list" aria-label="Your chats">${list(state)}</aside>
    <section class="c-talk">${isNew ? fresh(view, person) : conversation(view, person)}</section></div>`;
}

/* ---- after every drawing ---- */

let place = { of: "", top: 0 }; // which conversation stands there, and how far it is scrolled
/** A new question goes to the top of the window with its answer below it. Else the conversation stays where it was. */
function putInPlace(scroller, of) {
  const last = scroller.querySelector(".is-last");
  scroller.scrollTop = place.of === of ? place.top : last.offsetTop - 12;
  place = { of, top: scroller.scrollTop };
  scroller.addEventListener("scroll", () => { place.top = scroller.scrollTop; }, { passive: true });
}

let first = true;
function mount(main, api) {
  const box = field(), { state } = api, scroller = main.querySelector(".c-scroll");
  if (scroller) putInPlace(scroller, `${state.open} ${now(state).turns.length}`);
  find(main.querySelector(".c-list"));
  hold();
  grow(box);
  box.addEventListener("keydown", sendOnEnter);
  box.addEventListener("input", () => typed(box, api));
  box.addEventListener("paste", (event) => {
    const files = [...event.clipboardData.files];
    if (files.length === 0) return;
    event.preventDefault();
    void takeFiles(api, files);
  });
  main.querySelector("#c-file")?.addEventListener("change", ({ target }) => { void takeFiles(api, [...target.files]); });
  followOpen(api);
  twoAgain(state);
  if (!first) return;
  first = false;
  // With a mouse the person can write at once. On a phone the keyboard would jump over the page.
  if (matchMedia("(hover: hover)").matches) box.focus({ preventScroll: true });
  void learnMore(api);
  void learnNames(api);
  // Skills belong to an account.
  if (!api.me?.thisComputer) void skills().then((ready) => { if (ready.length > 0) api.draw({ skilled: true }); });
  const visit = new AbortController();
  const { signal } = visit;
  addEventListener("amc-session-ended", () => {
    visit.abort();
    leave();
    stopSecond();
    person = null;
  }, { once: true });
  addEventListener("pagehide", () => { leaveProgram(api); leave(); stopSecond(); }, { signal });
  addEventListener("pageshow", event => { if (event.persisted) location.reload(); }, { signal });
  addEventListener("popstate", () => {
    api.shut();
    const id = requested(api.state.chats);
    if (id === "codex") location.reload();
    else void openChat(api, id, "replaceState").catch(error => problem(api, error));
  }, { signal });
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) void checkVisit().then(() => refresh(api)).catch(() => undefined);
  }, { signal });
  document.addEventListener("input", ({ target }) => seek(target, api), { signal });
}

function typed(box, { state, set }) {
  set({ typed: box.value });
  grow(box);
  // What waits for a reload: a question that did not arrive, and what stands in the field.
  keepDraft(state.open, [!state.sent?.there && state.sent?.text, box.value].filter(Boolean).join("\n\n"));
  if (box.value === "/" && !state.ai?.helperId && state.skilled) document.querySelector('[data-act="add"]').click();
}

/** The search fields: over the list of chats, and over a long list of AIs. */
function seek(target, { say }) {
  if (target.matches("[data-find]")) {
    const left = find(target.closest(".c-list, .c-listpop"));
    say(left === 1 ? "1 chat" : `${left} chats`);
  } else if (target.matches("[data-seek]")) {
    const wanted = target.value.trim().toLowerCase();
    for (const line of target.parentElement.querySelectorAll('[data-act="take"]')) {
      line.hidden = !line.textContent.toLowerCase().includes(wanted);
    }
  }
}

/* ---- the presses ---- */

const acts = {
  ...answerActs,
  ...programActs,
  ...menuActs,
  ...helpActs,
  ...twoActs,
  ...wayActs,
  /** The button is free again at once: AMC takes some seconds to start a chat, and the answer can be stopped meanwhile. */
  send(_, __, api) {
    if (!api.state.ai && field().value.trim()) return firstSend(api);
    if (api.state.ai?.helperId) return ask(api, field().value, api.state.files);
    void ask(api, field().value, api.state.files);
    return undefined;
  },
  idea(text, button, api) {
    write(text);
    keepDraft(api.state.open, text);
    return acts.send(undefined, button, api);
  },
  who: (_, button, api) => (api.state.ai ? menuActs.who(_, button, api) : connect(api)),
  ways: (way, _, api) => connect(api, { way }),
  stop: (_, __, api) => halt(api),
  async open(id, _, api) {
    api.shut();
    try { await openChat(api, id); } catch (error) {
      if (!id.startsWith("program:")) throw error;
      problem(api, error);
    }
  },
  async new(_, __, api) {
    api.shut();
    await openChat(api, "new");
    field().focus();
  },
  chats: (_, __, api) => api.show(html`<div class="c-listpop">${list(api.state, "c-find-box")}</div>`,
    { label: "Your chats", look: "menu c-pop" })
};

void start({
  page: "chat", title: "Chat", render, acts, mount,
  load: async ({ me }) => { person = me; return load(); }
});
