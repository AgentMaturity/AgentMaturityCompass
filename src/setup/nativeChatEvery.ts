import type { Interface } from "node:readline";
import { lasts, type Every } from "../console/assets/chat/everyWords.js";

/** `/every 10m ...` of the terminal chat: one question again and again while this chat is open. In memory only, so the end of the chat ends it. It belongs to the chat in which it began: a copy of that chat keeps it, another chat ends it. */
export interface ChatEvery {
  /** The first question goes out now, as what the person typed. */
  readonly start: (what: Every) => void;
  /** False when nothing came again. */
  readonly stop: () => boolean;
  /** For the person: what comes again and when. Null without one. */
  readonly line: () => string | null;
}
/** The side of the chat itself. */
export interface ChatEveryRun extends ChatEvery {
  /** An answer ended. One that was stopped or did not come ends the repetition. */
  readonly answered: (whole: boolean) => void;
  /** The person goes on in another chat or begins a new one, or the chat before goes on. A repetition that runs ends, with one sentence for the person. */
  readonly otherChat: () => void;
  /** Before the box opens: the question whose time has come, or null. */
  readonly due: () => string | null;
  /** While the box is open: it rings when the time comes and nobody has begun to write, and Esc in an empty box ends the repetition. */
  readonly bell: () => { readonly signal: AbortSignal; /** Whether it rang. */ readonly shut: () => boolean };
}

const AGAIN_MS = 3_000; // the person writes: AMC looks again after this
const clock = (at: number): string => new Date(at).toLocaleString("en-GB", { ...(new Date(at).toDateString() === new Date().toDateString() ? {} : { day: "numeric", month: "short" }), hour: "2-digit", minute: "2-digit" });

export function createChatEvery(terminal: Interface, say: (line: string) => void, above: (print: () => void) => void): ChatEveryRun {
  let run: Every & { readonly at: number; readonly until: number; readonly left: number; /** Its question is on the way. */ readonly out: boolean } | null = null;
  const end = (why: string): null => { run = null; say(why); return null; };
  return {
    start: what => { run = { ...what, at: Date.now() + what.every, until: Date.now() + what.length, left: what.times - 1, out: true }; },
    stop: () => { const was = run !== null; run = null; return was; },
    line: () => run === null ? null : `Asks again at ${clock(run.at)}, every ${lasts(run.every)}, ${run.left === 1 ? "once more" : `${run.left} more times`}, not after ${clock(run.until)}. Esc or /every off stops it.`,
    answered: whole => {
      if (run === null) return;
      if (!whole) { end("The last answer was not complete, so AMC does not ask again."); return; }
      if (run.out && run.left < 1) { end("That was the last time, so AMC does not ask again."); return; }
      if (run.at > run.until || Date.now() > run.until) { end("There is no time for another question."); return; }
      run = { ...run, out: false };
    },
    otherChat: () => { if (run !== null) end("This is another chat, so AMC does not ask again."); },
    due: () => {
      if (run === null) return null;
      if (run.out) return end("The last question did not get an answer, so AMC does not ask again.");
      if (Date.now() < run.at) return null;
      if (Date.now() > run.until) return end("The time is over, so AMC does not ask again.");
      run = { ...run, at: Date.now() + run.every, left: run.left - 1, out: true };
      return run.words;
    },
    bell: () => {
      const alarm = new AbortController();
      let timer: NodeJS.Timeout | undefined;
      const wait = (ms: number) => { timer = setTimeout(() => { if (run === null) return; if (terminal.line === "") alarm.abort(); else wait(AGAIN_MS); }, Math.max(0, ms)); };
      const onKey = (_: unknown, key: { readonly name?: string } | undefined) => { if (key?.name === "escape" && run !== null && terminal.line === "") above(() => { end("AMC does not ask again."); }); };
      if (run !== null) { wait(run.at - Date.now()); process.stdin.on("keypress", onKey); }
      return { signal: alarm.signal, shut: () => { clearTimeout(timer); process.stdin.removeListener("keypress", onKey); return alarm.signal.aborted; } };
    }
  };
}
