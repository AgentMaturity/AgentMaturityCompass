import { lookupModelPrice } from "../product/modelPricing.js";

/** The most output tokens one chat answer may ask for, in the terminal and in Studio. */
export const CHAT_MAX_TOKENS = 16_384;
/** A model the catalog does not know, and the local stand-in, whose replies are canned and short. */
const UNKNOWN_MODEL_TOKENS = 8192, STAND_IN_TOKENS = 512;

/** The output tokens one chat answer gets when the person gave no number: the model's own limit, at most CHAT_MAX_TOKENS. */
export function chatMaxTokens(provider: string, model: string | null): number {
  if (provider === "ondevice") return 1024;
  if (provider === "stub") return STAND_IN_TOKENS;
  return Math.min((model === null ? null : lookupModelPrice(model)?.maxOutputTokens) ?? UNKNOWN_MODEL_TOKENS, CHAT_MAX_TOKENS);
}
