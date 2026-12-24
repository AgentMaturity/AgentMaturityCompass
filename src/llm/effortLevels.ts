/** Which levels of thinking an AI takes in a chat, from the rules its requests have to pass (./reasoningParams.ts). */
import { claudeLevels } from "./providers/anthropicThinkingDefaults.js";
import { EFFORT_LEVELS, reasoningParamsFor, type Effort } from "./reasoningParams.js";

export interface EffortLevels {
  /** AMC can ask this AI for these. */
  readonly offered: readonly Effort[];
  /** The company names these for this model, so a person's usual level can count without asking. */
  readonly known: readonly Effort[];
}

/**
 * DeepSeek takes the thinking of earlier answers back only beside tools (./request/deepseekChatEncoder.ts), and AMC never
 * leaves recorded words out. So a chat without tools has to work without thinking from its first message.
 */
export const mustNotThink = (provider: string, tools: string): boolean => provider === "deepseek" && tools === "none";

/** Google, "Thinking" (aistudio.google.com/docs/thinking, read 2026-12-24). It names no model that can stop thinking. */
const GEMINI_KNOWN: readonly (readonly [RegExp, readonly Effort[]])[] = [
  [/^gemini-3-pro-preview$/, ["low", "high"]],
  [/^gemini-(?:4-(?:carbon|neon|hydrogen)|helium|3\.8-flash|3\.6-flash|3\.5-flash-lite|3\.1-pro-preview|3\.1-flash-lite|3-flash-preview|2\.5-flash-lite|robotics-er-2-preview)$/,
    ["low", "medium", "high"]]
];

/** Google names a level above "high" for these, on the page of its newer interface. AMC uses the older one, so nobody knows yet. */
const GEMINI_XHIGH = /^gemini-(?:4-(?:neon|hydrogen)|helium)$/;

function takes(provider: string, effort: Effort): boolean {
  try { return reasoningParamsFor(provider, { effort }, { maxTokens: 4096 }) !== null; } catch { return false; } // A refusal is the answer here. The request itself is checked again with its own words.
}

export function effortLevels(provider: string, model: string | null, tools: string): EffortLevels {
  // The levels of Claude differ from model to model, so without its name none of them is sure.
  if (provider === "anthropic") return model === null ? { offered: EFFORT_LEVELS, known: [] } : claudeLevels(model);
  const offered = mustNotThink(provider, tools) ? ["off"] as const : EFFORT_LEVELS.filter(effort => takes(provider, effort));
  // Ollama says itself what a model can do (`thinking.values` in /api/show). AMC does not ask it yet.
  if (provider === "ollama") return { offered, known: [] };
  if (provider !== "gemini" && provider !== "gemini-audio") return { offered, known: offered };
  const named = GEMINI_KNOWN.find(([name]) => name.test(model ?? ""))?.[1] ?? [];
  return { offered: offered.filter(effort => effort !== "xhigh" || GEMINI_XHIGH.test(model ?? "")), known: offered.filter(effort => named.includes(effort)) };
}
