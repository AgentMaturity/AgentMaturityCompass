import type { ChildProcess } from "node:child_process";
import type { Readable } from "node:stream";
import { beginSignatureChecks } from "../ledger/signaturesAhead.js";

/** Set on a program that the chat starts before the next question is there. */
export const CHAT_NEXT_RUN_ENV = "AMC_CHAT_NEXT_RUN";
const KEEP_MS = 10 * 60_000;

/**
 * In the program that waits: comes back when the question is there, or false when none came. It stands before the program
 * reads the folder for its answer, so what changed in the meantime counts for the question. Meanwhile it works out the
 * signatures of the rows that are there now: that gives no verdict, and the check of the question reads every row again.
 * Only the command that answers a question waits; for every other one the variable says nothing.
 */
export async function questionHasCome(command: string, input: Readable = process.stdin): Promise<boolean> {
  const early = process.env[CHAT_NEXT_RUN_ENV] === "1";
  delete process.env[CHAT_NEXT_RUN_ENV]; // for this program only, not for those that it starts
  if (!early || command !== "agent-loop run") return true;
  const signatures = beginSignatureChecks(process.cwd());
  if (input.readableLength === 0 && !input.readableEnded) {
    await new Promise<void>(come => { for (const event of ["readable", "end", "error", "close"]) input.once(event, () => { come(); }); });
  }
  if (input.readableLength === 0) return false;
  await signatures; // several cores end this sooner than the check, which works out what is missing one by one
  return true;
}

export interface NextRun {
  /** Starts the program for the next question, unless it waits already with these switches. */
  readonly prepare: (switches: readonly string[], start: () => ChildProcess) => void;
  /** The waiting program, when it was started with these switches and still runs. It belongs to the caller then. */
  readonly take: (switches: readonly string[]) => ChildProcess | null;
  readonly stop: () => void;
}

/**
 * Loading AMC takes most of the time until the first word of an answer. So the chat keeps one program that has loaded and
 * waits for the question. When it cannot start, the question starts its own program, and nobody is told.
 */
export function createNextRun(): NextRun {
  let waiting: { readonly child: ChildProcess; readonly key: string; readonly end: NodeJS.Timeout } | null = null;
  const runs = (child: ChildProcess) => child.exitCode === null && child.signalCode === null;
  const release = () => { const one = waiting; waiting = null; clearTimeout(one?.end); return one; };
  // It has read nothing and written nothing, so it can end at any moment.
  const stop = () => { release()?.child.kill("SIGKILL"); };
  return {
    stop,
    prepare: (switches, start) => {
      const key = JSON.stringify(switches);
      if (waiting?.key === key && runs(waiting.child)) return;
      stop();
      try {
        const child = start();
        child.on("error", () => { if (waiting?.child === child) release(); });
        const end = setTimeout(stop, KEEP_MS);
        end.unref();
        waiting = { child, key, end };
      } catch { /* the question starts its own */ }
    },
    take: switches => {
      if (waiting === null) return null;
      if (waiting.key !== JSON.stringify(switches) || !runs(waiting.child)) { stop(); return null; }
      return release()!.child;
    }
  };
}
