import { roomInFolder } from "../budgets/answerRoom.js";
import { lookupModelPrice } from "../product/modelPricing.js";
import { abilitiesOf, CUT_THE_ANSWER } from "./modelAbilities.js";
import { claudeVersion } from "./providers/anthropicThinkingDefaults.js";

/** The most output tokens one chat answer may ask for, in the terminal and in Studio. Thinking counts as output. */
export const CHAT_MAX_TOKENS = 64_000;
const USUAL_TOKENS = 16_384, HARD_TOKENS = 32_768;
/** A model nobody told AMC about, and the local stand-in, whose replies are canned and short. */
const UNKNOWN_MODEL_TOKENS = 8192, STAND_IN_TOKENS = 512;

/** More thinking needs more room, or nothing is left for the answer. */
function roomFor(effort: unknown): number {
  const level = typeof effort === "string" ? effort.toLowerCase() : "";
  return level === "max" ? CHAT_MAX_TOKENS : level === "high" || level === "xhigh" ? HARD_TOKENS : USUAL_TOKENS;
}

/**
 * The longest answer of a model by its name, for one that neither its company's list nor AMC's catalog named here.
 * Anthropic's list of models (read 2026-12-25): every Claude from 4.5 on writes 64,000 tokens or more. OpenAI's list
 * names no number. Every GPT from 5 on has 128,000 in AMC's catalog.
 */
function byName(provider: string, model: string): number {
  const claude = provider === "anthropic" ? claudeVersion(model) : null;
  const gpt = provider === "openai" || provider === "openai-responses" ? /^gpt-(\d+)/.exec(model) : null;
  return (claude ?? 0) >= 4.5 || Number(gpt?.[1] ?? 0) >= 5 ? CHAT_MAX_TOKENS : UNKNOWN_MODEL_TOKENS;
}

export interface AnswerPlace {
  /** How hard the AI thinks in this chat. */
  readonly effort?: unknown;
  /** What the person chose as the length of one answer (setting `chat.max-tokens`). It counts before the room for thinking. */
  readonly length?: unknown;
  readonly workspace: string;
  readonly agentId: string;
}

/** An AI whose answers have one length here, whatever somebody chose. */
export const hasOwnLength = (provider: string): boolean => provider === "chatgpt" || provider === "ondevice" || provider === "stub";

const CHOSEN_TOKENS: Readonly<Record<string, number>> = { short: 2048, medium: 8192, longest: CHAT_MAX_TOKENS };

/**
 * The output tokens one chat answer gets when nobody typed a number: the length that the person chose, or the room for the
 * level of thinking. At most what the model can write, a quarter of what it reads at once where somebody said that number,
 * so that the chat itself has room too, and what the signed numbers of the folder leave. A program that ends an answer where
 * its memory ends refuses no question for the room of its answer, so there it is half.
 */
export function chatMaxTokens(provider: string, model: string | null, place?: AnswerPlace): number {
  if (provider === "ondevice") return 1024;
  if (provider === "stub") return STAND_IN_TOKENS;
  if (model === null) return UNKNOWN_MODEL_TOKENS;
  const said = abilitiesOf(provider, model), part = said?.reads ? Math.max(1, Math.floor(said.reads / (CUT_THE_ANSWER.includes(provider) ? 2 : 4))) : Infinity;
  const longest = Math.min(said?.longest ?? lookupModelPrice(model)?.maxOutputTokens ?? byName(provider, model), part);
  const folder = place === undefined ? Infinity : roomInFolder(place.workspace, place.agentId, { provider, model }, USUAL_TOKENS);
  const chosen = hasOwnLength(provider) ? undefined : CHOSEN_TOKENS[String(place?.length)];
  return Math.min(chosen ?? roomFor(place?.effort), longest, folder);
}
