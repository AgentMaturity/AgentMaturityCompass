// The frame around every page of the new look, and the one way to make such a page.
//
// pages/chat.html has <body data-look="new" data-page="chat"> with an empty <main id="main">, and links only sheets of
// assets/look/. assets/chat.js calls start({ … }) once:
//
//   page    its name in the address and in data-page
//   title   "Chat" makes the window say "Chat · AMC"
//   place   which of the six places is marked (places.js). Leave it out when it is the page itself
//   load    async ({ me }) => the first state. me is the person who is signed in
//   keep    let load run the tool in its existing .page, with subscribe for a shared stop stream
//   render  (state) => the whole page, a result of html`…` with one h1. The light stands behind data-lamp
//   acts    what a press does: keep(value, button, api) for <button data-act="keep" data-val="7">, and for
//           <form data-act="keep"> when it is sent. A second press does nothing until the first has ended
//   mount   (main, api) => its clean-up, or nothing. For listeners and streams. Runs after every drawing of the page,
//           the clean-up before the next one
//
// api.state is the state, frozen. api.set({ … }) changes it and draws nothing.
// api.draw({ … }) changes it and draws the whole page again. Focus, scroll position, typed words and choices stay.
//   So empty a field yourself before you draw. An element with data-result is read aloud and comes into view.
//   data-say on it holds other words for the voice.
// fill(element, html`…`) from html.js draws one part. Use it for what arrives while a person reads or types.
// api.show, ask, shut, toast, quiet, say, copy: a box, a question, close it, a note, take the note away, the voice, the clipboard (boxes.js).
//
// An error of load or of an act becomes plain words (plainError.js), and the person can go on. Names of acts that start
// with "amc-" belong to the frame. Without a person who is signed in, the frame says so and load does not run.

import { keepsAboutYou } from "../self/facts.js";
import { startReady } from "../startCode.js";
import { startSheet, startView } from "./parts/start.js";
import { accountNeeded, accountView, macApp, practiceView, showAccount } from "./parts/account.js";
import { startStopBand } from "./stops.js";
import { apiGet, getCurrentUser, installConsoleWorker, withBase, keepChoices, lockAmc, logout, forgetPendingCount, pendingApprovalCount, whoami } from "../api.js";
import { chosen } from "../choices.js";
import { plainErrorText } from "../plainError.js";
import { showShellNotice } from "../shell.js";
import { BOXES, ask, bookmark, clearBoxes, copy, quiet, say, show, shut, startBoxes, toast } from "./boxes.js";
import { openFind } from "./find.js";
import { findActs } from "./findMore.js";
import { helpActs } from "./help.js";
import { fill, html } from "./html.js";
import { ico, word } from "./icons.js";
import { btn, face, shownAs } from "./kit.js";
import { coverActs, coverNow, coverPerson, startCover, trueWords } from "./cover.js";
import { COVERED } from "./coverRule.js";
import { markFind, openKeys, pressed, run } from "./keys.js";
import { lightUp } from "./light.js";
import { choicesNow, openMoreMenu, openPersonMenu } from "./menus.js";
import { newerActs, startNewer } from "./newer.js";
import { noticeActs, startNotices, tabWaits } from "./notices.js";
import { openedByItself, rememberPage } from "./startPage.js";
import { PLACES, spaceOf } from "./places.js";
import { startVisits } from "./visit.js";
import { chatRole } from "../self/facts.js";

/** When a session ends, the frame empties every page. Decision pages handle their own cleanup. */
const EMPTY_THEMSELVES = ["approvals", "memory"];
/** What a person without an account may use. Every other page says what will stand there and how to get it. */
const WITHOUT_ACCOUNT = ["home", "chat", "settings", "toolbox", "integrations", "connect", "example", "leaves"];
/** What the example cannot show, because it has no account and no owner. */
const NOT_IN_PRACTICE = ["about-you", "folder-instructions", "organisation", "skills", "hooks", "plugins", "bring", "old-chats", "schedules", "users", "profile", "house-rules", "ai-rules", "folders", "example"];

export async function start({ page, title, place = page, load = async () => ({}), render, acts = {}, mount, keep = false, subscribe = undefined }) {
  document.title = `${title} · AMC`;
  const frame = drawFrame(place, keep);
  const protectedPage = !EMPTY_THEMSELVES.includes(page);
  let watching = false, telling = false, offline;
  let state = Object.freeze({});
  let me = null;
  let leave;
  const api = {
    get state() { return state; },
    get me() { return state.signedOut ? null : me; },
    set(patch) { if (!protectedPage || !state.signedOut) state = Object.freeze({ ...state, ...patch }); },
    draw(patch) {
      if (protectedPage && (state.signedOut || patch?.signedOut)) return endVisit();
      api.set(patch);
      leave?.();
      redraw(frame.page, render(state));
      leave = mount?.(frame.main, api);
      toPart(frame.page);
    },
    show: (...args) => { if (!state.signedOut) show(...args); },
    ask: (...args) => { if (!state.signedOut) ask(...args); }, shut,
    toast: (...args) => { if (!state.signedOut) toast(...args); }, quiet,
    say: text => { if (!state.signedOut) say(text); }, copy
  };
  function endVisit() {
    if (state.signedOut) return;
    leave?.();
    state = Object.freeze({ signedOut: true });
    clearBoxes();
    frame.showPerson(null);
    for (const id of ["ownerNotices", "newer"]) document.getElementById(id)?.remove();
    fill(frame.page, html`<h1 class="sr">${title}</h1>`);
    showShellNotice("signedOut");
  }
  if (protectedPage) window.addEventListener("amc-session-ended", endVisit);
  window.addEventListener("amc-person-changed", () => {
    if (!me || state.signedOut) return;
    me = getCurrentUser();
    frame.showPerson(me);
  });
  const accountPage = (view = accountView) => {
    startSheet(document);
    fill(frame.page, view(page, title, macApp()));
  };
  const begin = async () => {
    const headline = html`<h1 class="sr">${title}</h1>`;
    if (!keep) fill(frame.page, html`${headline}<p class="wait-note">One moment.</p>`);
    try {
      me = await whoami();
      if (state.signedOut) return;
      frame.showPerson(me);
      if (me && !me.thisComputer && !watching && page !== "stop-all") { // that page is the long form of the band
        startStopBand(frame.main, apiGet, withBase, subscribe);
        watching = true;
      }
      if (me && !telling) {
        startNotices(me);
        startVisits(me);
        void startNewer(me);
        telling = true;
      }
      const byItself = me && openedByItself(), // who signs in first comes back here, and it counts then
         notHere = (view) => byItself ? location.replace("./home") : accountPage(view);
      if (me?.thisComputer && !WITHOUT_ACCOUNT.includes(page) && !(page === "about-you" && keepsAboutYou(me))) return notHere();
      if (me?.userId === "local-demo" && NOT_IN_PRACTICE.includes(page)) return notHere(practiceView);
      // Nobody chose a page: the example, and a role that cannot ask an AI, begin with Home.
      if (me && byItself && page === "chat" && !chosen("start.page") && (me.userId === "local-demo" || chatRole(me))) return location.replace("./home");
      // In a new browser the choice of the person comes with the answer who is here, after AMC opened the usual page.
      if (me && byItself && chosen("start.page") && globalThis.amcGoToStart?.(`${page}${location.search}`)) return;
      // A link of the terminal or the Mac app opens a chat. It goes on to the page that AMC opens with.
      if (me && startReady && page === "chat" && !location.search && globalThis.amcGoToStart?.("chat")) return;
      if (me) rememberPage();
      if (me && keep) {
        await load(api);
        return;
      }
      if (me) return api.draw(await load(api));
      fill(frame.page, headline);
      showShellNotice("signedOut");
    } catch (error) {
      if (state.signedOut) return;
      report(error);
      if (accountNeeded(error)) {
        accountPage();
        return;
      }
      fill(frame.page, signedOut(error) ? headline : html`${headline}${page === "stop-all" && html`<p>AMC did not answer. Start AMC again or end the agents’ own programs.</p>`}${trouble(error)}`);
    }
  };
  const open = async () => {
    await begin();
    if (api.me) offline ??= installConsoleWorker(); // last: the first time, the browser reads every file of AMC
  };
  listen({ ...acts, ...frameActs(api, frame, keep ? () => location.reload() : open) }, api);
  if (startReady && !await linkOpened(frame.page, keep)) return;
  await open();
}

/** A link can lead to a part that the page draws later, like `./home#cost`. The page goes there once, as long as nobody scrolled. */
let part = globalThis.location?.hash.slice(1);
export function toPart(page) {
  const target = part && scrollY === 0 && document.getElementById(part);
  if (!target || !page.contains(target)) return;
  part = "";
  target.scrollIntoView({ block: "center" });
}

async function linkOpened(page, keep) {
  startSheet(document);
  if (!keep) fill(page, startView("loading", macApp()));
  const failed = await startReady;
  if (!failed) return true;
  fill(page, startView(failed, macApp()));
  return false;
}

/* ---- the bars around the page ---- */

const placeLink = (now) => ({ id, name, to }) => html`<a href="${to}" data-place="${id}"${id === now && html` aria-current="page"`}>${
  ico(id)}<span>${name}</span></a>`;

const topBar = (now) => html`<header class="top">
  <div class="brand"><a href="./home" aria-label="AMC, home">${word(19)}</a><span class="space">${spaceOf()}</span>
    <button type="button" id="cover-sign" data-act="amc-uncover" hidden></button></div>
  <nav class="nav glass" aria-label="Places">${PLACES.map(placeLink(now))}</nav>
  <div class="top-end">
    <button type="button" class="find" data-act="amc-find" aria-label="Find">${
      ico("search", 20)}<span>Find</span><kbd></kbd></button>
    <button type="button" class="me" data-act="amc-person" aria-label="You and your settings">${face("")}</button>
  </div></header>`;

/** A phone has room for four places. The others stand behind More. */
const phoneBar = (now) => html`<nav class="tabs" aria-label="Places">${PLACES.filter((place) => place.phone).map(placeLink(now))}
  <button type="button" data-act="amc-more"${PLACES.some((place) => place.id === now && !place.phone) && html` aria-current="page"`}>${
    ico("more")}<span>More</span></button></nav>`;

/** Puts the bars, the light and the boxes around <main>. The page itself is drawn into .page, beside shared notices. */
function drawFrame(now, keep) {
  document.documentElement.dataset.depth = chosen("look.depth") === "pro" ? "pro" : "simple";
  startCover();
  const main = document.querySelector("main");
  const world = document.createElement("div");
  world.className = "world";
  main.before(world);
  fill(world, html`<div class="sky" aria-hidden="true"></div><canvas class="field" aria-hidden="true"></canvas>
    ${topBar(now)}${phoneBar(now)}`);
  markFind();
  world.querySelector(".tabs").before(main);
  main.tabIndex = -1;
  if (!keep) fill(main, html`<div class="page"></div>`);
  document.body.insertAdjacentHTML("afterbegin", String(html`<a class="skip" href="#main">Skip to main content</a>`));
  document.body.insertAdjacentHTML("beforeend", String(BOXES));
  startBoxes();
  startCover();
  const { redraw: redrawLand } = lightUp(world);
  new MutationObserver(redrawLand).observe(document.documentElement, { attributeFilter: ["data-theme", "data-look-accent"] });
  addEventListener("scroll", () => world.classList.toggle("scrolled", scrollY > 12), { passive: true });
  window.addEventListener("amc-requests-changed", () => {
    forgetPendingCount();
    showApprovals(world);
  });
  return { main, page: main.querySelector(".page"), showPerson: (me) => showPerson(world, me) };
}

function showPerson(world, me) {
  coverPerson(me);
  world.querySelector("#roleGateNote")?.remove();
  if (me?.userId === "local-demo") {
    world.querySelector(".page").insertAdjacentHTML("beforebegin", String(html`<aside id="roleGateNote" class="demo-strip">
      <span>You are looking at an example. Made-up data. No AI ran.</span>
      ${btn("Use AMC for real", { act: "amc-real" })}</aside>`));
  }
  world.querySelector(".space").textContent = spaceOf(me);
  fill(world.querySelector(".me"), face(me?.thisComputer ? "" : me?.username, 40, shownAs(me)));
  showApprovals(world);
}

let countRead = 0;
function showApprovals(world) {
  const read = ++countRead;
  void pendingApprovalCount().then((count) => {
    if (read !== countRead) return;
    tabWaits(count);
    for (const link of world.querySelectorAll('[data-place="approvals"]')) {
      link.querySelector(".count")?.remove();
      link.removeAttribute("aria-label");
      if (!(count > 0)) continue;
      const shown = count >= 50 ? "50+" : String(count); // api.js stops counting at 50
      link.setAttribute("aria-label", `Approvals, ${shown} waiting`);
      link.append(Object.assign(document.createElement("b"), { className: "count", textContent: shown }));
    }
  });
}

/* ---- drawing the page ---- */

// Settings show the saved choice until AMC accepts the change.
const keepChoice = field => field?.type === "select-one" && field.dataset.setting === undefined && !field.matches(":disabled");

/** Draws the page and gives back what a person had in hand. */
function redraw(page, content) {
  const first = Boolean(page.querySelector(".wait-note"));
  const focused = page.contains(document.activeElement) ? bookmark(document.activeElement) : undefined;
  const typed = typedWords(page);
  const choices = [...page.querySelectorAll("select[id]")].filter(keepChoice);
  const opened = [...page.querySelectorAll("details[id][open]")].map(({ id }) => id);
  const before = page.querySelector("[data-result]"), told = before && trueWords(before);
  const at = scrollY;
  fill(page, content);
  coverNow(); // the voice below says what stands on the page
  page.classList.toggle("arrives", first);
  typed.forEach(putBack);
  choices.forEach(putBackChoice);
  for (const id of opened) document.getElementById(id)?.setAttribute("open", "");
  scrollTo(0, at);
  const result = page.querySelector("[data-result]");
  if (result && trueWords(result) !== told) {
    // A live result already has its own voice, including alerts and status messages.
    if (!result.closest('[role="alert"], [role="status"], [aria-live="polite"], [aria-live="assertive"]')) say(result.dataset.say ?? result.innerText);
    result.scrollIntoView({ block: "nearest" });
  }
  if (!focused) return;
  const next = focused() ?? result ?? page.querySelector("h1");
  if (next && !next.matches("a, button, input, textarea, select, summary")) next.tabIndex = -1;
  next?.focus({ preventScroll: true });
}

function putBackChoice(before) {
  const options = [...before.options], picked = before.selectedOptions[0];
  const first = options.find(option => option.defaultSelected) ?? options.find(option => !option.matches(":disabled"));
  if (!picked || picked === first) return;
  const field = document.getElementById(before.id);
  if (!keepChoice(field) || field.value !== first?.value) return; // The page chose something else.
  // Some lists use the position as the value, so check what it names too.
  if ([...field.options].some(option => option.value === picked.value && trueWords(option) === trueWords(picked) && !option.matches(":disabled"))) field.value = picked.value;
}

function typedWords(page) {
  return [...page.querySelectorAll("input[id], textarea[id]")]
    .filter((field) => field.type !== "file" && (field.value !== field.defaultValue || field === document.activeElement))
    .map(({ id, value, defaultValue, selectionStart, selectionEnd }) => ({ id, value, typed: value !== defaultValue, selectionStart, selectionEnd }));
}

function putBack({ id, value, typed, selectionStart, selectionEnd }) {
  const field = document.getElementById(id);
  if (!field) return;
  if (typed) field.value = value;
  // A field that the page drew with its words again keeps the caret where the person types.
  if (selectionStart !== null && field.value === value) field.setSelectionRange(selectionStart, selectionEnd);
}

/** The shared notice "You are signed out." stands there already (api.js), so nothing else needs to say it. */
const signedOut = (error) => error?.status === 401;
/** An error that no server sent is a mistake in a page, or a request without an answer. The console shows it as well. */
const report = (error) => { if (!error?.status) reportError(error); };

const trouble = (error) => html`<section class="trouble pane" role="alert" data-lamp>
  <h2>This page could not be opened.</h2><p>${plainErrorText(error)}</p>
  <div class="actions">${btn("Try again", { act: "amc-again", go: true })}</div></section>`;

/* ---- what a press does ---- */

function listen(acts, api) {
  const working = new WeakSet();
  const press = async (control) => {
    if (working.has(control)) return;
    working.add(control);
    control.setAttribute("aria-busy", "true");
    try {
      await acts[control.dataset.act](control.dataset.val, control, api);
    } catch (error) {
      if (api.state.signedOut || error?.code === COVERED) return; // cover.js says it, with a button
      report(error);
      if (accountNeeded(error)) {
        const button = control.querySelector('button[type="submit"], button:not([type])') ?? control;
        const action = button.getAttribute("aria-label") || button.textContent.trim() || "Continue";
        showAccount(action, api.me, error.message);
      } else if (!signedOut(error)) toast(plainErrorText(error), { stay: true });
    } finally {
      working.delete(control);
      control.removeAttribute("aria-busy");
    }
  };
  // Safari gives a button the focus of a mouse press only when it has a tabindex. A box needs that focus, to bring the
  // person back to what opened it. data-pointer lasts until the next key: base.css draws no ring as long as it is there.
  document.addEventListener("pointerdown", (event) => {
    document.documentElement.dataset.pointer = "";
    const button = event.target.closest("button");
    if (button) button.tabIndex = 0;
  }, true);
  document.addEventListener("click", (event) => {
    const button = event.target.closest("button[data-act]");
    if (!button) return;
    button.focus({ preventScroll: true }); // for the press of a screen reader, which has no pointer and no key
    void press(button);
  });
  document.addEventListener("submit", (event) => {
    event.preventDefault();
    if (event.target.dataset.act) void press(event.target);
  });
  document.addEventListener("keydown", (event) => {
    keys(event);
    const control = pressed(event);
    if (control) void press(control); // not click(): the focus stays, for example in the message field
  }, true);
  acts["amc-key"] = (id) => { const control = run(id); return control && press(control); };
}

function keys(event) {
  delete document.documentElement.dataset.pointer;
  // A key that stays down does not press again. Else one long press would answer the question that it has just opened.
  if (event.repeat && ["Enter", " "].includes(event.key) && event.target.closest?.("button, a, summary")) event.preventDefault();
}

const frameActs = (api, frame, begin) => ({
  "amc-account": value => showAccount(value || "Keep my work", api.me),
  "amc-real": () => macApp()
    ? api.ask("Use AMC for real", "Open your own workspace on this Mac.",
      btn("Open My Workspace", { to: "./open-my-workspace", go: true }))
    : api.ask("Use AMC for real", html`Type <code>amc</code> in a terminal.`,
      btn("Copy command", { act: "amc-copy", val: "amc", icon: "copy" })),
  ...coverActs,
  "amc-find": () => openFind({ me: api.me, state: api.state }),
  "amc-keys": () => openKeys(),
  ...noticeActs,
  ...newerActs,
  ...findActs,
  "amc-tools": () => openFind({ me: api.me, typing: false }),
  "amc-person": () => openPersonMenu(api.me),
  "amc-more": () => openMoreMenu(api.me),
  ...helpActs,
  "amc-shut": shut,
  "amc-quiet": quiet,
  "amc-again": begin,
  "amc-look": (look) => pick("amc-look", "look.theme", look),
  "amc-detail": (detail) => pick("amc-detail", "look.depth", detail),
  "amc-copy": (text, button) => copy(text, { button }),
  "amc-lock": () => api.me?.thisComputer ? showAccount("Lock AMC", api.me, "", api.me.account ? "Sign in with your password first. Then you can lock AMC." : "Make an account first. Then you can lock AMC.") : lockAmc(),
  "amc-out": async () => {
    // Also when AMC did not answer: the page for signing in then says what is wrong.
    await logout().catch(() => undefined);
    location.assign("./login");
  }
});

const choose = (act, value) => {
  for (const button of document.querySelectorAll(`[data-act="${act}"]`)) {
    button.setAttribute("aria-pressed", String(button.dataset.val === value));
  }
};
/** The button shows the choice at once. When AMC could not keep it, the button goes back with the page. */
const pick = async (act, id, value) => {
  choose(act, value);
  try { await keepChoices({ [id]: value }); } catch (error) { choose(act, choicesNow()[act]); throw error; }
};
