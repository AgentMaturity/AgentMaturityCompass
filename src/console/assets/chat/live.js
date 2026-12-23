// The answer of an AI while it is written: the words as AMC passes them on, and the moment when the answer is complete.
import { liveAddress, read } from "./server.js";

const LOOK_AGAIN = 4000, WITHOUT_STREAM = 1000, SOON = 250; // milliseconds between two readings of the chat
const WRITING = new Set(["starting", "running", "cancel-requested", "releasing", "verifying"]);
export const writing = (task) => WRITING.has(task?.state);

/**
 * Follows one chat until its answer is complete. The stream carries the words. The chat itself is read at the end, and
 * every few seconds in between: a stream can break, and then the page must still learn how the answer ended.
 * @param {string} id
 * @param {{ words: (text: string) => void, held: (yes: boolean) => void, seen: (chat: object) => void,
 *   lost: (error: Error) => void, broke?: () => void, mismatch?: () => void }} on
 *   words: the whole answer so far. held: AMC keeps the rest back until the answer is complete.
 *   seen: the chat was read, complete or not. lost: AMC does not answer; it is asked again all the same.
 *   broke: the stream ended before the answer did.
 * @returns {{ stop: () => void, look: () => Promise<void> }} look: read the chat now
 */
export function follow(id, on) {
  let text = "", reading = false, ended = false, soon = false, timer = 0;
  const stream = new EventSource(liveAddress(id));
  const stop = () => { ended = true; clearTimeout(timer); stream.close(); };
  const look = async () => {
    if (reading || ended) return;
    reading = true;
    clearTimeout(timer);
    try {
      const chat = await read(id);
      if (ended) return;
      soon ||= chat.task.state === "cancel-requested";
      if (!writing(chat.task)) stop();
      on.seen(chat);
    } catch (error) {
      if (ended) return;
      if (error?.status === 401 || error?.status === 404) stop();
      on.lost(error);
    } finally {
      reading = false;
      const pause = soon ? SOON : stream.readyState === EventSource.CLOSED ? WITHOUT_STREAM : LOOK_AGAIN;
      if (!ended) timer = setTimeout(look, pause);
    }
  };
  const listen = (name, act) => stream.addEventListener(name, (event) => { if (!ended) act(JSON.parse(event.data)); });
  listen("words", ({ from, text: next }) => {
    // `from` counts characters. A piece that does not fit onto the end replaces what stood there; 0 begins anew.
    text = text.slice(0, from) + next;
    on.held(false);
    on.words(text);
  });
  listen("again", () => { on.held(false); text = ""; on.words(text); });
  listen("held", () => on.held(true));
  // The last words are here, but the record can still be open for a moment.
  listen("end", ({ matches }) => {
    if (text && matches === false) on.mismatch?.();
    soon = true;
    void look();
  });
  listen("idle", look);
  stream.addEventListener("error", () => {
    if (ended) return;
    on.broke?.();
    if (stream.readyState === EventSource.CLOSED) void look();
  });
  timer = setTimeout(look, LOOK_AGAIN);
  return { stop, look };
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
  if (!more) return;
  let end = place;
  while (end.lastChild) end = end.lastChild;
  if (end.nodeType !== Node.TEXT_NODE) return;
  const span = Object.assign(document.createElement("span"), { className: "c-tail" });
  const last = end.splitText(Math.max(0, end.length - TAIL));
  last.replaceWith(span);
  span.append(last);
}
