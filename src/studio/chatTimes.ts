/** How long the program behind a chat runs at most, and how long one answer may work. */
import { regulatedLeaseProfile } from "../leases/regulatedProfile.js";

const MINUTE = 60_000;
export interface ChatTimes {
  /** The program, and the pass for its tools (nativeTaskLeases.ts). */
  readonly lifetimeMs: number;
  /** The work of one answer. The wait for a person does not count. */
  readonly turnTimeoutMs: number;
}
export const LONGEST_TIMES: ChatTimes = Object.freeze({ lifetimeMs: 180 * MINUTE, turnTimeoutMs: 60 * MINUTE });

/** A signed plan can allow a shorter pass. Then the program ends with it, and an answer gets a third, so that a program serves more than one. */
export function chatTimes(workspace: string): ChatTimes {
  const pass = regulatedLeaseProfile(workspace).maxLeaseTtlMs;
  if (pass === null || pass >= LONGEST_TIMES.lifetimeMs) return LONGEST_TIMES;
  return { lifetimeMs: pass, turnTimeoutMs: Math.min(LONGEST_TIMES.turnTimeoutMs, Math.floor(pass / 3)) };
}

/** "3 hours", "60 minutes", "1 minute". */
export function timeWords(ms: number): string {
  const minutes = Math.max(1, Math.round(ms / MINUTE));
  if (minutes >= 120 && minutes % 60 === 0) return `${minutes / 60} hours`;
  return minutes === 1 ? "1 minute" : `${minutes} minutes`;
}
export const answerStopWords = ({ turnTimeoutMs }: ChatTimes): string =>
  `The answer worked for ${timeWords(turnTimeoutMs)}, so AMC stopped it. What was written stays. Send a message to go on.`;
