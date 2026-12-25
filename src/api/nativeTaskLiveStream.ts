import type { ServerResponse } from "node:http";
import type { LiveReader, LiveStream } from "../studio/nativeTaskLive.js";

/** A comment this often keeps the connection open, and finds a person who has signed out while nothing is written. */
const BEAT_MS = 15_000;
/** A browser that lost the connection comes back after this time. */
const RETRY_MS = 3_000;

/**
 * Sends the live words of a chat to one page as server-sent events. `mayRead` is asked again before every send, so the
 * stream ends when the person signs out or loses the right to read the chat. A page that does not take its data is sent
 * nothing more; when it does, it gets all that is new in one piece. One that takes nothing from one comment to the next
 * is let go, so a vanished page holds neither memory nor a place.
 */
export function streamLiveWords(res: ServerResponse, open: (reader: LiveReader) => LiveStream, mayRead: () => boolean): void {
  let full = false, waited = false;
  const stream = open({ changed: () => { send(); }, close: () => { if (full) cut(); else finish(); } });
  const beat = setInterval(() => {
    if (!full) send(": \n\n"); else if (waited) cut(); else waited = true;
  }, BEAT_MS);
  const leave = (): void => { clearInterval(beat); stream.release(); };
  const finish = (): void => { leave(); res.end(); };
  // `leave` first: a connection that broke before the stream began closes no second time.
  const cut = (): void => { leave(); res.destroy(); };
  // A refusal wants to write its own answer, which throws here: the stream has begun.
  const allowed = (): boolean => { try { return mayRead(); } catch { return false; } };
  const send = (before = ""): void => {
    if (full) return;
    if (!allowed()) { finish(); return; }
    const text = before + stream.read().map(({ event, data }) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`).join("");
    if (text !== "") full = !res.write(text);
  };
  res.on("close", leave); res.on("error", leave);
  res.on("drain", () => { full = false; waited = false; send(); });
  res.statusCode = 200;
  res.setHeader("content-type", "text/event-stream; charset=utf-8");
  res.setHeader("connection", "keep-alive");
  res.flushHeaders();
  send(`retry: ${RETRY_MS}\n\n`);
}
