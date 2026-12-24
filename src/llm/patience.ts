/** How long AMC waits for an AI that sends nothing, before its first word and between two words. */
import type { LlmStreamTimeouts } from "./adapter/streamTimeouts.js";

export const LONGEST_PATIENCE_MINUTES = 60;
const USUAL_MINUTES = 5, SLOW_MINUTES = 15;

export interface Wait {
  /** What the person chose, or null: AMC decides. */
  readonly minutes: number | null;
  /** How hard the AI thinks. From "Hard" on it can be silent for long. */
  readonly effort?: unknown;
  /** An AI on this computer first has to load, and can be slow. */
  readonly local: boolean;
}

/** One number for all three, because some services send their first line together with the first word. */
export function waitsFor({ minutes, effort, local }: Wait): LlmStreamTimeouts {
  const hard = typeof effort === "string" && ["high", "xhigh", "max"].includes(effort.toLowerCase());
  const ms = (minutes ?? (local || hard ? SLOW_MINUTES : USUAL_MINUTES)) * 60_000;
  return { connectTimeoutMs: ms, firstByteTimeoutMs: ms, streamIdleTimeoutMs: ms };
}
