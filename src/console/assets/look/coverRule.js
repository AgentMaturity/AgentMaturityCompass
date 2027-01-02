// "I am showing my screen", without a page: until when names are covered in this browser, what is covered, and which
// writes still go out then. cover.js covers the page, and api.js asks refusal() before every write.
//
// While names are covered nobody can answer a question: a covered path or name would be a yes to something that nobody
// read. So the list below names what passes. Every other write is refused, also one that is built later.

export const COVERED = "NAMES_COVERED";
export const COVER_KEY = "amc-cover";
const HOUR = 3_600_000;

/** When the cover ends, or 0. It counts for this browser and not for the account: another computer shows no screen. */
export function coveredUntil() {
  try {
    const end = Number(globalThis.localStorage?.getItem(COVER_KEY));
    return end > Date.now() ? end : 0;
  } catch { return 0; } // no storage in this window: then nothing can be covered (keepCover says so)
}

/** The mark on the page counts too: a page that still shows covered names sends no yes, also when the hour is just over. */
export const isCovered = () => coveredUntil() > 0 || globalThis.document?.documentElement?.dataset?.covered !== undefined;

/** For a page that remembers a try to answer: true when the answer has to wait. The note with "Uncover" comes, and the question stays as it is. */
export function mustUncover() {
  if (!isCovered()) return false;
  globalThis.dispatchEvent?.(new Event("amc-covered"));
  return true;
}

/** Starts an hour, or ends it. Returns whether this browser kept it. */
export function keepCover(on) {
  try {
    if (on) localStorage.setItem(COVER_KEY, String(Date.now() + HOUR)); else localStorage.removeItem(COVER_KEY);
  } catch { return false; }
  return (coveredUntil() > 0) === on;
}

/* ---- which writes pass ---- */

/** The body may hold these words and no other: a yes that an address takes one day is refused by itself. */
const only = (...words) => (body) => Object.keys(body ?? {}).every((word) => words.includes(word));
const MESSAGE = ["clientRequestId", "expectedRevision", "prompt", "input"];
/** A way of working can only make AMC stricter (src/studio/chatWay.ts). Small changes without a question are a yes and no way. */
const NEXT = [...MESSAGE, "way", "wayBefore", "byItself"];
const START = only(...MESSAGE, "agentId", "provider", "model", "tools", "settings", "maxSteps", "maxTokens");

const PASS = [
  // A new chat, but not one with a folder: that carries a yes to its tools.
  ["POST", /^\/api\/v1\/native-tasks$/, (body) => ["none", "web"].includes(body?.tools) && START(body)],
  // The next message, which may have to open the chat again or to make room for it ("rest"), and its stop.
  ["POST", /^\/api\/v1\/native-tasks\/[\w-]+\/(?:turn|steer|cancel|release|resume)$/, (body) => [undefined, "rest"].includes(body?.intent) && only(...NEXT, "text", "intent")(body)],
  // How a person sorts their own list, which AMC also does by itself when an answer was read, and a search in the own chats and in the old ones.
  ["POST", /^\/api\/v1\/chats\/marks$/, only("chats")],
  ["POST", /^\/api\/v1\/chats\/search$/, only("words", "after")],
  ["POST", /^\/api\/v1\/chats\/brought\/search$/, only("words")],
  // A chat with a helper. To start or to open one carries a yes to the program.
  ["POST", /^\/api\/v1\/program-chats\/[\w-]+\/(?:turn|stop)$/, only(...MESSAGE)],
  // Stopping one agent or all of them. The end of a stop has another address and does not pass.
  ["POST", /^\/api\/v1\/(?:fleet\/freeze|runtime\/kill-switch)$/],
  // The end of a yes for a whole chat: after it AMC asks again.
  ["POST", /^\/api\/v1\/approvals\/standing\/[\w-]+\/end$/, only()],
  // Reading which AIs are connected. The same address also takes keys, so only this word passes.
  ["POST", /^\/api\/v1\/a4\/connections\/(?:keys|chatgpt)$/, (body) => body?.action === "status" && only("action")(body)],
  // The settings of the person. Those of the workspace have another address.
  ["PATCH", /^\/api\/v1\/settings$/],
  ["POST", /^\/(?:auth\/(?:login|logout|owner-check|lock|unlock|here)|pair\/claim)$/]
];

/** Why this write may not go out now, or null. */
export function refusal(path, { method = "GET", body } = {}) {
  if (method === "GET" || !isCovered()) return null;
  const [address] = String(path).split("?");
  const passes = PASS.some(([verb, form, fits]) => verb === method && form.test(address) && (!fits || fits(body)));
  return passes ? null : "Names are covered now. Uncover them first.";
}

/* ---- what is covered ---- */

const HOME = /(?<![\p{L}\p{N}._-])(?:[A-Za-z]:)?(?:\/(?:Users|home)\/[^/\s"'`<>|:;,)\]]+|\\{1,2}Users\\{1,2}(?:[^\\/:*?"<>|\r\n]+(?=\\)|[^\\\s"'`<>|:;,)\]]+))/gu;
const MAIL = /[\p{L}\p{N}._%+-]+@[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)*\.\p{L}{2,}/gu;
export const NAME = "[name]";

const whole = (words, flags) => words.length > 0 && new RegExp(`(?<![\\p{L}\\p{N}])(?:${[...new Set(words)].sort((one, two) => two.length - one.length)
  .map((word) => word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})(?![\\p{L}\\p{N}])`, flags);
let names = [];
/** Everybody whom a message about a stop names, with the form of the name. */
const stoppers = new Map();

/** The names of the person who is signed in, of the workspace, and of everybody in an unread notice. A part of a full name counts
 *  only as it is written, because "Will" and "Mark" are words too. */
export function learnNames(me, space = "") {
  const full = String(me?.fullName ?? "").trim();
  const known = [me?.thisComputer ? "" : me?.username, me?.osUser, full, me?.settings?.["account.shown-name"]?.trim(), space,
    ...(me?.ownerNotices ?? []).flatMap(({ username, by, osUser }) => [username, by, osUser])];
  names = [whole(known.filter((word) => typeof word === "string" && word), "giu"),
    whole(full.split(/\s+/).filter((word) => word.length > 2), "gu")].filter(Boolean);
}

/** Somebody who stopped something, before the message names them. The page may show the name already, so cover.js looks at it again. */
export function learnStopper(name) {
  if (stoppers.has(name)) return;
  stoppers.set(name, whole([name], "giu"));
  globalThis.dispatchEvent?.(new Event("amc-names"));
}

export const hide = (text) => [...names, ...stoppers.values()].reduce((left, form) => left.replace(form, NAME), text.replace(HOME, "~").replace(MAIL, NAME));
