// The answer of an AI while it is written: the words as AMC passes them on, and the moment when the answer is complete.
import { isCovered } from "../look/coverRule.js";
import { liveSlot } from "../look/parts/liveSlot.js";
import { liveAddress, read } from "./server.js";

const FIRST_LOOK = 1200, LOOK_AGAIN = 4000, HIDDEN = 30000, SOON = 250; // milliseconds between two readings of the chat
const WRITING = new Set(["starting", "running", "cancel-requested", "releasing", "verifying"]);
export const writing = (task) => task?.queue ? task.queue.teardown === null : WRITING.has(task?.state);
/** A plan asked and got its answer. The words for background work speak of checks that nobody chose for a plan. */
export const planDone = ({ queue }) => queue?.plan === true && queue.state === "NOT_CHECKABLE" && queue.teardown === "sealed";

/**
 * Follows one chat until its answer is complete. The stream carries the words. The chat itself is read at the end, and
 * every few seconds in between: a stream can break, and then the page must still learn how the answer ended.
 * @param {string} id
 * @param {{ words: (text: string) => void, held: (yes: boolean) => void, seen: (chat: object) => void,
 *   waiting?: (yes: boolean) => void, have?: () => object, lost: (error: Error) => void, broke?: () => void, mismatch?: () => void }} on
 *   words: the whole answer so far. held: AMC keeps the rest back until the answer is complete.
 *   have: what the page shows of the chat already.
 *   seen: the chat was read, complete or not. lost: AMC does not answer; it is asked again all the same.
 *   broke: the stream ended before the answer did.
 * @param {number} [revision] The revision sent to the AI, independent of the message count in a copied chat.
 * @returns {{ stop: () => void, look: () => Promise<void> }} look: read the chat now
 */
export function follow(id, on, revision = 1) {
  let reading = false, ended = false, soon = false, looked = false, timer, disconnect, repeat = false, polling = false;
  const close = () => { disconnect?.(); disconnect = null; };
  const stop = () => {
    ended = true;
    clearTimeout(timer);
    close();
    document.removeEventListener?.("visibilitychange", visibility);
  };
  const schedule = () => {
    clearTimeout(timer);
    if (!ended) timer = setTimeout(look, document.hidden ? HIDDEN : soon ? SOON : looked ? LOOK_AGAIN : FIRST_LOOK);
  };
  const open = () => {
    if (ended || document.hidden || polling || disconnect) return;
    const fallback = () => {
      polling = true;
      queueMicrotask(() => { if (!ended && polling) on.waiting?.(true); });
      close();
    };
    disconnect = liveSlot(() => listen(id, revision, on, {
      done() { soon = true; void look(); },
      fallback,
      newer() { close(); void look(); }
    }), fallback, id.startsWith("program:"));
  };
  async function look() {
    if (ended) return;
    if (reading) { repeat = true; return; }
    reading = looked = true;
    clearTimeout(timer);
    try {
      const chat = await read(id, 0, on.have?.());
      if (ended) return;
      soon ||= chat.task.state === "cancel-requested";
      if (!writing(chat.task) || chat.task.revision > revision) stop();
      on.seen(chat);
      if (!repeat) open();
      if (!ended && polling) on.waiting?.(true);
    } catch (error) {
      if (ended) return;
      if (error?.status === 401 || error?.status === 404) stop();
      on.lost(error);
    } finally {
      reading = false;
      if (repeat && !document.hidden) { repeat = false; void look(); }
      else schedule();
    }
  }
  function visibility() {
    if (document.hidden) { close(); schedule(); }
    else { polling = false; on.waiting?.(false); void look(); }
  }
  document.addEventListener?.("visibilitychange", visibility);
  open();
  schedule();
  return { stop, look };
}

function listen(id, revision, on, { done, newer, fallback }) {
  const stream = new EventSource(liveAddress(id));
  let text = "", closed = false, opened = false;
  stream.addEventListener("open", () => { opened = true; });
  const event = (name, act) => stream.addEventListener(name, ({ data }) => {
    if (closed) return;
    const part = JSON.parse(data);
    if (part.turn > revision) return newer();
    if (name === "idle" || part.turn === revision) act(part);
  });
  event("words", ({ from, text: next }) => {
    text = text.slice(0, from) + next;
    on.held(false);
    on.words(text);
  });
  event("again", () => { on.held(false); text = ""; on.words(text); });
  event("held", () => on.held(true));
  event("end", ({ matches }) => {
    if (text && matches === false) on.mismatch?.();
    done();
  });
  event("idle", done);
  stream.addEventListener("error", () => {
    if (closed) return;
    // EventSource hides HTTP status, including 503 NATIVE_LIVE_BUSY. Do not loop on a refused connection.
    if (opened) on.broke?.();
    if (!opened || stream.readyState === EventSource.CLOSED) fallback();
  });
  return { close() { closed = true; stream.close(); } };
}

const MANY = 12; // a frame shows this part of the words that still wait
/**
 * Words arrive in lumps. This lets them run in evenly. `draw` gets the text to show, and whether more of it waits. Long
 * texts take longer to draw, so they are drawn less often, and the window stays quick.
 */
export function pour(draw) {
  let goal = "", at = 0, frame = 0, rest = 0;
  const calm = () => document.hidden || document.documentElement.hasAttribute("data-calm")
    || matchMedia("(prefers-reduced-motion: reduce)").matches;
  const step = (now) => {
    frame = 0;
    if (now >= rest) {
      at = calm() ? goal.length : Math.min(goal.length, at + Math.max(2, Math.ceil((goal.length - at) / MANY)));
      const start = performance.now();
      draw(goal.slice(0, at), at < goal.length);
      rest = now + (performance.now() - start) * 4;
    }
    if (at < goal.length) frame = requestAnimationFrame(step);
  };
  return {
    to(text) {
      if (!text.startsWith(goal.slice(0, at))) at = 0;
      goal = text;
      if (document.hidden) { at = goal.length; draw(goal, false); } // a hidden window gets no frames
      else frame ||= requestAnimationFrame(step);
    },
    /** Draws at once what was shown before, into a page that was drawn anew. */
    again: () => draw(goal.slice(0, at), at < goal.length),
    stop() { cancelAnimationFrame(frame); frame = 0; goal = ""; at = 0; }
  };
}

const TAIL = 26; // characters
/** While words run in, the last ones are only half there: the eye follows them, and nothing jumps into the page. */
export function tail(place, more) {
  const old = place.querySelector(".c-tail");
  old?.replaceWith(...old.childNodes);
  place.normalize();
  if (!more || isCovered()) return; // a name in two pieces would not be found (look/cover.js)
  let end = place;
  while (end.lastChild) end = end.lastChild;
  if (end.nodeType !== Node.TEXT_NODE) return;
  const span = Object.assign(document.createElement("span"), { className: "c-tail" });
  const last = end.splitText(Math.max(0, end.length - TAIL));
  last.replaceWith(span);
  span.append(last);
}
