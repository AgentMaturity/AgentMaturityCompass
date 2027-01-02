/**
 * A command that runs on in the background: what `job_start` takes, and the call of `bash` that it becomes. The question
 * about it is asked for that call, so the page finds the words of the AI under the number of `job_start` (sessionAudit.ts).
 */
import { z } from "zod";

/** The time when the AI names none, and the longest one. */
const USUAL_MS = 30 * 60_000;
export const LONGEST_BACKGROUND_MS = 2 * 60 * 60_000;
export const backgroundArgs = z.object({ command: z.string().min(1).max(64_000), workdir: z.string().min(1).max(4_096).optional(),
  description: z.string().min(1).max(200).optional(), timeoutMs: z.number().int().positive().max(LONGEST_BACKGROUND_MS).default(USUAL_MS) }).strict();

const NUMBER = "job-";
/** The number of the call of `bash`, made from the one of `job_start`. */
export const backgroundCallId = (startCallId: string): string => `${NUMBER}${startCallId}`;
export const startOfBackground = (callId: string): string | null => callId.startsWith(NUMBER) ? callId.slice(NUMBER.length) : null;

/** Throws what is wrong with the arguments. */
export function backgroundCall(startArguments: unknown): { readonly arguments: Readonly<Record<string, string>>; readonly timeoutMs: number } {
  const { command, workdir, description, timeoutMs } = backgroundArgs.parse(startArguments);
  return { arguments: { command, ...(workdir === undefined ? {} : { workdir }), ...(description === undefined ? {} : { description }) }, timeoutMs };
}

/** For every place that shows the question to a person. */
export const backgroundWords = (timeoutMs: number): string => {
  const minutes = Math.ceil(timeoutMs / 60_000);
  return `Runs on in the background, for up to ${minutes === 1 ? "1 minute" : `${minutes} minutes`}, while the AI goes on.`;
};
