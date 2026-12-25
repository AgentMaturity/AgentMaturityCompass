import type { LiveTextNotice } from "../acp/acpLiveText.js";
import { redactSdkText } from "../sdk/amcEvidence.js";
import type { NativeTaskDescriptor } from "./nativeTaskDescriptors.js";
import { showable } from "./nativeTaskLiveSecrets.js";
import { NativeTaskServiceError, type NativeTaskActor } from "./nativeTaskTypes.js";
import { createStreamCap } from "./rateLimiter.js";

/** The events of `GET /api/v1/native-tasks/:id/live`. `turn` is the message's number; characters are UTF-16 units, as in JavaScript. */
export type LiveEvent =
  | { readonly event: "words"; readonly data: { readonly turn: number; readonly from: number; readonly text: string } }
  | { readonly event: "again"; readonly data: { readonly turn: number } }
  /** Many characters wait, because they may be part of a secret. It says no more than that. */
  | { readonly event: "held"; readonly data: { readonly turn: number } }
  | { readonly event: "end"; readonly data: { readonly turn: number; readonly matches: boolean } }
  | { readonly event: "idle"; readonly data: Readonly<Record<string, never>> };

/** One open page. */
export interface LiveReader {
  /** There is something new to read. A page that cannot take it now reads it later, in one piece. */
  changed(): void;
  /** The page must be let go: Studio closes. */
  close(): void;
}
export interface LiveStream {
  /** What this page has not been told yet, oldest first. */
  read(): readonly LiveEvent[];
  release(): void;
}

/** The most characters kept of one answer that is being written. The words stop there; the chat's record has all of them. */
const MAX_CHARACTERS = 512 * 1024;
/** A page is told when more characters than this wait, so that it can say why nothing comes. */
const LONG_WAIT = 400;
/** After a check of the text that took a millisecond, the next one waits this many: redaction is quadratic on some hostile texts. */
const REST = 10;
/** Pages that may follow answers at once: in all, and of one person. Each one holds a connection to Studio. */
const MAX_PAGES = 64;
const MAX_PAGES_PER_PERSON = 4;

/** How far a page has read. */
interface Place { readonly turn: number; readonly version: number; readonly length: number; readonly over: boolean; readonly held: boolean }

/**
 * The words of one chat while its answer is written, in memory only. They are provisional: each piece was signed before
 * it came here, but the answer is what the record holds, and a page reads the chat after `end`. The words are kept once;
 * every page holds only its place in them, so a slow or vanished page costs nothing and never slows the answer.
 */
export class LiveWords {
  private readonly readers = new Set<LiveReader>();
  private turn = 0;
  /** Grows by one when words that were shown do not count any more. */
  private version = 0;
  private over = true;
  private held = false;
  private matches = true;
  /** What a page may show, and the part of it from this answer's earlier requests (an agent asks the AI once for each step). */
  private text = "";
  private earlier = "";
  /** The latest request that sent words: its words as they came, and where its ending waits (`showable`). */
  private request: { readonly id: string; readonly raw: string; readonly waits: number; readonly failed: boolean } | undefined;
  private restsUntil = 0;

  constructor(private readonly now: () => number = () => performance.now()) {}

  /** The answer for this chat revision begins. A copy may already contain earlier messages. */
  begin(turn: number): void {
    this.clear();
    this.turn = turn; this.version = 0; this.over = false; this.matches = true; this.restsUntil = 0;
  }

  /** One notice of the chat's process (src/acp/acpLiveText.ts). */
  take(notice: LiveTextNotice): void {
    if (this.over) return;
    if ("end" in notice) this.requestEnded(notice.headerEventId, notice.end); else this.words(notice.headerEventId, notice.text);
  }

  /** The answer is over. `stands`: its words stand in the record; false when the answer failed. */
  end(stands: boolean): void {
    if (this.over) return;
    this.over = true; this.matches &&= stands;
    this.tell();
    this.clear(); // A page that has not read the last words finds them in the chat.
  }

  open(reader: LiveReader): LiveStream {
    let seen: Place | undefined;
    this.readers.add(reader);
    return {
      read: () => {
        const events = this.news(seen);
        seen = { turn: this.turn, version: this.version, length: this.text.length, over: this.over, held: this.held };
        return events;
      },
      release: () => { this.readers.delete(reader); }
    };
  }

  close(): void {
    for (const reader of [...this.readers]) try { reader.close(); } catch { /* it is gone already */ }
  }

  private words(request: string, text: string): void {
    if (this.request?.id !== request) {
      if (this.request?.failed) {
        // The AI was asked again, or another AI took over: the failed request's words do not count.
        if (this.text !== this.earlier) this.version += 1;
        this.text = this.earlier;
      } else if (this.request !== undefined) this.earlier = `${this.text}\n\n`;
      this.request = { id: request, raw: "", waits: 0, failed: false };
    }
    const { raw, waits } = this.request;
    this.request = { ...this.request, raw: raw + text.slice(0, Math.max(0, MAX_CHARACTERS - this.earlier.length - raw.length)) };
    const started = this.now();
    if (started < this.restsUntil) return; // shown with a later piece, or at the end of this request
    const safe = showable(this.request.raw, waits), done = this.now();
    this.restsUntil = done + REST * (done - started);
    this.request = { ...this.request, waits: safe.waits };
    this.show(this.earlier + safe.text, this.request.raw.length - safe.waits > LONG_WAIT);
  }

  private requestEnded(id: string, end: { readonly truncated: boolean; readonly mismatch?: true; readonly failed?: true }): void {
    if (this.request?.id !== id) return; // it sent no words
    const { raw, waits } = this.request, failed = end.failed === true;
    this.request = { ...this.request, failed };
    if (end.mismatch) this.matches = false;
    // A text that broke off may end in the middle of a secret, so its waiting ending stays hidden.
    const whole = !failed && !end.truncated && this.earlier.length + raw.length < MAX_CHARACTERS;
    this.show(this.earlier + (whole ? redactSdkText(raw) : showable(raw, waits).text));
  }

  private show(all: string, held = false): void {
    const next = all.slice(0, MAX_CHARACTERS), begins = held && !this.held;
    this.held = held;
    if (!this.text.startsWith(next)) { // else nothing new, or the ending waits
      if (!next.startsWith(this.text)) this.version += 1; // a later word made earlier words part of a secret
      this.text = next;
    } else if (!begins) return;
    this.tell();
  }

  private news(seen: Place | undefined): readonly LiveEvent[] {
    const { turn, text, over, matches } = this, words = (from: number): LiveEvent => ({ event: "words", data: { turn, from, text: text.slice(from) } });
    const held: readonly LiveEvent[] = this.held ? [{ event: "held", data: { turn } }] : [];
    if (seen === undefined) return over ? [{ event: "idle", data: {} }] : [words(0), ...held];
    const same = seen.turn === turn, again = same && seen.version !== this.version, from = same && !again ? seen.length : 0;
    // New words end the wait that a page was told of, so one that goes on after them is told again.
    return [...(again ? [{ event: "again", data: { turn } } as const] : []), ...(text.length > from ? [words(from)] : []),
      ...(same && seen.held && !again && text.length <= from ? [] : held),
      ...(over && !(same && seen.over) ? [{ event: "end", data: { turn, matches } } as const] : [])];
  }

  private tell(): void {
    for (const reader of [...this.readers]) try { reader.changed(); } catch { /* one page stops neither the answer nor another page */ }
  }

  private clear(): void { this.text = ""; this.earlier = ""; this.request = undefined; this.held = false; }
}

/** Opens a page on the words of a chat, within Studio's limits. The caller has checked that the chat is this person's. */
export function liveDoor(): (actor: NativeTaskActor, chat: { readonly descriptor: Pick<NativeTaskDescriptor, "trial" | "detached">; readonly live: LiveWords },
  reader: LiveReader) => LiveStream {
  const cap = createStreamCap(MAX_PAGES, MAX_PAGES_PER_PERSON, "refuse");
  return (actor, { descriptor, live }, reader) => {
    if (descriptor.trial || descriptor.detached) throw new NativeTaskServiceError("LIVE_UNAVAILABLE", 409,
      "This chat does not show its answer word by word. Read the chat to see the answer.");
    const leave = cap.admit(actor.principalId, () => { reader.close(); });
    if (!leave) throw new NativeTaskServiceError("LIVE_BUSY", 503, "Too many pages show answers word by word now. Read the chat to see the answer.");
    const stream = live.open(reader);
    return { read: stream.read, release: () => { stream.release(); leave(); } };
  };
}
