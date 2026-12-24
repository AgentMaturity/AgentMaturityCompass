// AMC calls a person who looks at something else: an answer is ready, an agent needs a yes. The title of the tab says it
// always. A notice of the browser says it when the person allowed that. This computer makes the notice, so nothing leaves it.
//
// frame.js calls startNotices once. chat/flow.js sends the event amc-answer-ready. noticeWorker.js shows the notice and
// opens the page after a press. A notice never holds words of a chat. A name stands in it only when a person gave it and
// switched names on.
import { installConsoleWorker, itemsForMe, withBase } from "../api.js";
import { chosen } from "../choices.js";
import { store } from "../shell.js";
import { say, toast } from "./boxes.js";
import { macApp } from "./parts/account.js";

const TOLD = "amc-news-told", ASKED = "amc-news-asked";
const EVERY = 30_000, LONG = 60_000;
export const BLOCKED = "Your browser does not let AMC send notices. Allow them for this address in the settings of the browser.";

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
/** How many things wait for this person. null: AMC cannot say it now. */
export function tabWaits(count) {
  waits = count ?? 0;
  draw();
}

/* ---- what is new, and its words ---- */

/** Requests that nobody was told about. The first reading only remembers what is there. */
export const news = (before, now, told) => before ? now.filter(({ id }) => !before.includes(id) && !told.includes(id)) : [];

export function requestWords(items, at = Date.now()) {
  if (items.length > 1) return `${items.length} things need you.`;
  const left = Math.floor((items[0].expiresTs - at) / 60_000);
  return `An agent asks you something.${left > 0 && left < 120 ? ` ${left} ${left === 1 ? "minute" : "minutes"} left.` : ""}`;
}

export function answerWords({ ok, needs, name }, withName) {
  const words = needs ? "An AI asks you something" : ok ? "Your answer is ready" : "An answer ended without a result";
  return withName ? `${words}: ${name?.replace(/\s+/g, " ").trim().slice(0, 60) || "A chat"}.` : `${words}.`;
}

/* ---- telling it once ---- */

function readTold() {
  try {
    const told = JSON.parse(kept(TOLD) ?? "[]");
    return Array.isArray(told) ? told : [];
  } catch { return []; }
}
/** Two windows can see the same thing. The first one tells it. */
const claim = (ids) => navigator.locks.request(TOLD, () => {
  const told = readTold(), mine = ids.filter((id) => !told.includes(id));
  if (mine.length > 0) store(TOLD, JSON.stringify([...told, ...mine].slice(-50)));
  return mine;
});

async function send(notice) {
  const worker = (await navigator.serviceWorker.getRegistration("./"))?.active;
  worker?.postMessage({ notice });
  return Boolean(worker);
}

async function answerReady({ id, revision, path, ...how }) {
  if (!inFront()) {
    unread = true;
    draw();
  }
  const wish = how.needs ? (chosen("messages.needs-me") === false ? "never" : "away") : chosen("messages.answer-ready") ?? "away";
  if (wish === "never" || permission() !== "granted" || (await claim([`${id}:${revision}`])).length === 0) return;
  await send({ text: answerWords(how, chosen("messages.show-names") === true), tag: id, path, always: wish === "always" });
}

/* ---- requests of agents ---- */

/**
 * In front the frame counts them. In the back one window of AMC reads the list for all, as long as it lives, and tells the
 * others what it saw, so that the next one goes on from there.
 */
function watchRequests(name) {
  const channel = new BroadcastChannel(name), end = new AbortController(), { signal } = end;
  let before = null;
  channel.addEventListener("message", ({ data }) => {
    before = data;
    tabWaits(data.length);
  });
  const look = async (remember = false) => {
    const now = await itemsForMe().catch(() => null);
    if (!now || signal.aborted) return;
    const fresh = remember ? [] : news(before, now, readTold());
    before = now.map(({ id }) => id);
    tabWaits(now.length);
    channel.postMessage(before);
    if (fresh.length === 0 || chosen("messages.needs-me") === false || permission() !== "granted") return;
    const mine = await claim(fresh.map(({ id }) => id));
    const items = fresh.filter(({ id }) => mine.includes(id));
    if (items.length > 0) await send({ text: requestWords(items), tag: "amc-requests", path: "./approvals" });
  };
  const run = () => {
    if (!inFront()) void look(true);
    addEventListener("blur", () => void look(true), { signal });
    addEventListener("amc-requests-changed", () => { if (!inFront()) void look(); }, { signal });
    const clock = setInterval(() => { if (document.hidden) void look(); }, EVERY);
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
  // Without an account a chat has no tools, so no request can come.
  const watch = () => me.thisComputer ? () => undefined : watchRequests(`amc-news ${withBase("/")} ${me.userId}`);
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
  const url = new URL(path, location.href), chat = (where) => new URLSearchParams(where.search).get("chat");
  if (url.origin === location.origin && url.pathname === location.pathname && chat(url) !== chat(location)) location.assign(url);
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
