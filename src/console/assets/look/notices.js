// AMC calls a person who looks at something else: an answer is ready, an agent needs a yes. The title of the tab says it
// always. A notice of the browser says it when the person allowed that. This computer makes the notice, so nothing leaves it.
//
// frame.js calls startNotices once. chat/flow.js sends the event amc-answer-ready, and so does chat/background.js for a command
// that ended. noted.js knows the chats that no page follows any more. quiet.js knows the quiet hours. noticeWorker.js shows
// the notice and opens the page after a press. A notice never holds words of a chat. A name stands in it only when a person
// gave it and switched names on.
import { apiGet, installConsoleWorker, itemsForMe, withBase } from "../api.js";
import { chosen } from "../choices.js";
import { store } from "../shell.js";
import { say, toast } from "./boxes.js";
import { isCovered } from "./coverRule.js";
import { readNoted, stepsSoFar } from "./noted.js";
import { macApp } from "./parts/account.js";
import { quietNow, quietWords } from "./quiet.js";

const TOLD = "amc-news-told", ASKED = "amc-news-asked", HELD = "amc-news-held";
const EVERY = 30_000, LONG = 60_000;
export const BLOCKED = "Your browser does not let AMC send notices. Allow them for this address in the settings of the browser.";

const chatOf = (where) => new URLSearchParams(where.search).get("chat");
const shows = (url) => url.pathname === location.pathname && chatOf(url) === chatOf(location);
const inFront = () => !document.hidden && document.hasFocus();
const kept = (key) => { try { return localStorage.getItem(key); } catch { return null; } };

/** What the browser says: "granted", "denied", "default", "insecure" for an address without https, or "none". */
export function permission() {
  if (!isSecureContext) return "insecure";
  return "Notification" in globalThis && "serviceWorker" in navigator && navigator.locks ? Notification.permission : "none";
}

/* ---- the title of the tab ---- */

let title = "", waits = 0, unread = false;
function draw() {
  if (title) document.title = `${waits > 0 ? `(${waits >= 50 ? "50+" : waits}) ` : unread ? "• " : ""}${title}`;
}
let onPage;
/** The name of what stands on the page, for the tab and the Window menu of the Mac app. While names are covered (cover.js) it is not there. */
export function nameTab(name, privateChat = false) {
  if (!onPage) globalThis.addEventListener?.("amc-cover-changed", () => nameTab(...onPage));
  onPage = [name, privateChat];
  const words = `${privateChat || isCovered() ? "Chat" : name} · AMC`;
  if (title) title = words;
  document.title = words;
  draw();
}
/** How many things wait for this person. null: AMC cannot say it now. */
export function tabWaits(count) {
  waits = count ?? 0;
  draw();
}

/* ---- what is new, and its words ---- */

/** Requests that nobody was told about. The first reading only remembers what is there. */
const news = (before, now, told) => before ? now.filter(({ id }) => !before.includes(id) && !told.includes(id)) : [];

function requestWords(items, at = Date.now()) {
  if (items.length > 1) return `${items.length} things need you.`;
  const left = Math.floor((items[0].expiresTs - at) / 60_000);
  return `An agent asks you something.${left > 0 && left < 120 ? ` ${left} ${left === 1 ? "minute" : "minutes"} left.` : ""}`;
}

function answerWords({ ok, needs, command, name }, withName) {
  const words = needs ? "An AI asks you something" : command ? `A command in the background ${{ done: "is finished", failed: "ended with an error" }[command] ?? "was stopped"}`
    : ok ? "Your answer is ready" : "An answer ended without a result";
  return withName ? `${words}: ${name?.replace(/\s+/g, " ").trim().slice(0, 60) || "A chat"}.` : `${words}.`;
}

const workWords = (minutes, steps, name) =>
  `${name ? `${name.replace(/\s+/g, " ").trim().slice(0, 60)}: still` : "Still"} working after ${minutes} minutes${steps ? `, ${steps}` : ""}.`;

/** A notice stands on the screen of the computer, where the page cannot cover a name. */
const withNames = () => chosen("messages.show-names") === true && !isCovered();

/* ---- telling it once ---- */

function readTold() {
  try {
    const told = JSON.parse(kept(TOLD) ?? "[]");
    return Array.isArray(told) ? told : [];
  } catch { return []; }
}
/** Without https a browser has no locks. Then it shows no notices either, and a note on the page may come twice. */
const alone = async (work) => navigator.locks ? navigator.locks.request(TOLD, work) : work();
/** Two windows can see the same thing. The first one tells it. */
const claim = (ids) => alone(() => {
  const told = readTold(), mine = ids.filter((id) => !told.includes(id));
  if (mine.length > 0) store(TOLD, JSON.stringify([...told, ...mine].slice(-50)));
  return mine;
});

async function send(notice) {
  const worker = (await navigator.serviceWorker.getRegistration("./"))?.active;
  worker?.postMessage({ notice: { ...notice, silent: chosen("messages.sound") !== true } });
  return Boolean(worker);
}

/** One notice about so many things, or a place for them in the count until the quiet hours are over. */
async function tell(notice, count = 1) {
  if (permission() !== "granted") return;
  if (!quietNow(chosen("messages.quiet"))) await send(notice);
  else if (notice.always || !inFront()) await alone(() => store(HELD, String((Number(kept(HELD)) || 0) + count)));
}
async function tellHeld() {
  if (!kept(HELD) || permission() !== "granted" || quietNow(chosen("messages.quiet"))) return;
  const count = await alone(() => { const held = Number(kept(HELD)) || 0; store(HELD, null); return held; });
  if (count > 0) await send({ text: quietWords(count), tag: "amc-quiet", path: "./home" });
}

/** Who works on another page of AMC hears it there. The page that shows this chat says it already. */
function sayHere({ text, path }) {
  if (inFront() && !shows(new URL(path, location.href))) toast(`${text} It stands in Chat.`);
}

/** others: tells the other windows, for an answer that no chat page followed to its end. */
async function answerReady({ id, revision, path, ...how }, others) {
  if (!inFront()) {
    unread = true;
    draw();
  }
  const wish = how.needs ? (chosen("messages.needs-me") === false ? "never" : "away") : chosen("messages.answer-ready") ?? "away";
  if (wish === "never" || (await claim([`${id}:${revision}`])).length === 0) return;
  const text = answerWords(how, withNames());
  if (others && wish === "away") {
    sayHere({ text, path });
    others.postMessage({ ready: { text, path } });
  }
  await tell({ text, tag: id, path, always: wish === "always" });
}

/** During long work, when the person wants that and no page of AMC is in front. The next one takes the place of the last. In
 *  quiet hours it is left out: afterwards it would be old. A chat that waits for a yes does not work, and its request was told. */
async function stillWorking(chat) {
  const every = parseInt(chosen("messages.progress"), 10), minutes = Math.floor((Date.now() - chat.at) / 60_000);
  if (!(every > 0) || !(minutes >= every) || chat.asks || inFront() || permission() !== "granted" || quietNow(chosen("messages.quiet"))) return;
  if ((await claim([`${chat.id}:${chat.revision}:${Math.floor(minutes / every)}`])).length === 0) return;
  const steps = await stepsSoFar(chat).catch(() => "");
  await send({ text: workWords(minutes, steps, withNames() && chat.name), tag: chat.id, path: chat.path });
}

/* ---- requests of agents, a stop, and answers that no page follows ---- */

/** When a person stopped every agent, or 0. A record without a signature does not count (stops.js says so on the page). */
const stoppedAt = ({ kills }) => Math.max(0, ...kills.filter(({ mode, scope, signature }) =>
  mode === "stop_all" && scope?.kind === "workspace" && signature && signature !== "unsigned").map(({ issuedTs }) => issuedTs));

/**
 * One window of AMC does this for all, as long as it lives. It reads how the noted chats go on. In the back it also reads the
 * requests and the stop, which the frame does in front, and tells the others what it saw, so that the next one goes on from there.
 */
function watchNews(name, account) {
  const channel = new BroadcastChannel(name), end = new AbortController(), { signal } = end;
  let before = null, stop = null;
  channel.addEventListener("message", ({ data }) => {
    if (data.ready) return sayHere(data.ready);
    before = data;
    return tabWaits(data.length);
  });
  const lookAtStop = async (remember) => {
    const now = await apiGet("/api/v1/runtime/kill-switch").then(({ data }) => stoppedAt(data)).catch(() => null);
    if (now === null || signal.aborted) return;
    const fresh = !remember && stop !== null && now > stop;
    stop = now;
    if (!fresh || chosen("messages.needs-me") === false || permission() !== "granted" || (await claim([`stop:${now}`])).length === 0) return;
    await send({ text: "Every agent was stopped.", tag: "amc-stop", path: "./stop-all" }); // also in quiet hours
  };
  const look = async (remember = false) => {
    if (!account) return; // without one a chat has no tools, so no request can come
    void lookAtStop(remember);
    const now = await itemsForMe().catch(() => null);
    if (!now || signal.aborted) return;
    const fresh = remember ? [] : news(before, now, readTold());
    before = now.map(({ id }) => id);
    tabWaits(now.length);
    channel.postMessage(before);
    if (fresh.length === 0 || chosen("messages.needs-me") === false || permission() !== "granted") return;
    const mine = await claim(fresh.map(({ id }) => id));
    const items = fresh.filter(({ id }) => mine.includes(id));
    if (items.length > 0) await tell({ text: requestWords(items), tag: "amc-requests", path: "./approvals" }, items.length);
  };
  const lookAtChats = async () => {
    for (const chat of await readNoted()) if (!signal.aborted) await (chat.busy ? stillWorking(chat) : answerReady(chat, channel));
  };
  const run = () => {
    if (!inFront()) void look(true);
    addEventListener("blur", () => void look(true), { signal });
    addEventListener("amc-requests-changed", () => { if (!inFront()) void look(); }, { signal });
    const clock = setInterval(() => {
      if (document.hidden) void look();
      void lookAtChats().catch(() => undefined); // the next reading comes
      void tellHeld();
    }, EVERY);
    signal.addEventListener("abort", () => clearInterval(clock));
  };
  if (navigator.locks) {
    void navigator.locks.request(name, { signal }, () => {
      run();
      return new Promise((done) => { signal.addEventListener("abort", done); });
    }).catch(() => undefined); // the page went away before it was its turn
  } else run();
  return () => {
    end.abort();
    channel.close();
  };
}

/* ---- the start ---- */

export function startNotices(me) {
  if (me.userId === "local-demo" || macApp()) return; // made-up data; and the app has notices of its own
  title = document.title;
  const seen = () => {
    if (!inFront()) return;
    unread = false;
    draw();
  };
  const ready = ({ detail }) => void answerReady(detail);
  addEventListener("amc-answer-ready", ready);
  addEventListener("focus", seen);
  document.addEventListener("visibilitychange", seen);
  if ("serviceWorker" in navigator) navigator.serviceWorker.addEventListener("message", ({ data }) => goTo(data?.notice?.path));
  if (permission() === "granted") void installConsoleWorker();
  const watch = () => watchNews(`amc-news ${withBase("/")} ${me.userId}`, !me.thisComputer);
  let leave = watch();
  addEventListener("pagehide", () => leave());
  addEventListener("pageshow", ({ persisted }) => { if (persisted) leave = watch(); });
  addEventListener("amc-session-ended", () => {
    leave();
    removeEventListener("amc-answer-ready", ready);
    leave = () => undefined;
  }, { once: true });
}

/** After a press on a notice: this window showed that chat, and may show another one by now. */
function goTo(path) {
  if (!path) return;
  const url = new URL(path, location.href);
  if (url.origin === location.origin && url.pathname === location.pathname && !shows(url)) location.assign(url);
}

/* ---- the question of the browser ---- */

/** Once, under the first long answer that came while the person was away. AMC never asks the browser by itself. */
export function shallAsk(began) {
  if (!title || !began || Date.now() - began < LONG || inFront() || permission() !== "default"
    || chosen("messages.answer-ready") === "never" || kept(ASKED)) return false;
  store(ASKED, "1");
  return true;
}

export const noticeActs = {
  async "amc-notices"(_, __, api) {
    const answer = await Notification.requestPermission();
    store(ASKED, "1");
    if (answer === "granted") {
      await installConsoleWorker();
      say("Allowed. AMC tells you when an answer is ready.");
    } else if (answer === "denied") toast(BLOCKED, { stay: true });
    api.draw({ telling: null });
  },
  "amc-notices-no": (_, __, api) => api.draw({ telling: null }),
  async "amc-notices-test"() {
    await installConsoleWorker();
    await navigator.serviceWorker.ready;
    if (await send({ text: "This is how AMC tells you something.", tag: "amc-test", path: "./settings", always: true })) toast("Sent. If nothing appears, your computer may hold back notices of this browser.");
    else toast("AMC could not send it. Load the page again.");
  }
};
