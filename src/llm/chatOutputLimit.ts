import { lookupModelPrice } from "../product/modelPricing.js";

/** The most output tokens one chat answer may ask for, in the terminal and in Studio. Thinking counts as output. */
export const CHAT_MAX_TOKENS = 64_000;
const USUAL_TOKENS = 16_384;
/** A model the catalog does not know, and the local stand-in, whose replies are canned and short. */
const UNKNOWN_MODEL_TOKENS = 8192, STAND_IN_TOKENS = 512;

/** An AI whose answers have one length here, whatever somebody chose. */
export const hasOwnLength = (provider: string): boolean => provider === "chatgpt" || provider === "ondevice" || provider === "stub";

/** What a person chose as the length of one answer (setting `chat.max-tokens`). */
const chosenRoom = (length: unknown): number => length === "longest" ? CHAT_MAX_TOKENS : length === "medium" ? 8192 : length === "short" ? 2048 : USUAL_TOKENS;

/** The output tokens one chat answer gets when nobody typed a number: what the person chose or the usual ones, at most the model's own limit. */
export function chatMaxTokens(provider: string, model: string | null, place: { readonly length?: unknown } = {}): number {
  if (provider === "ondevice") return 1024;
  if (provider === "stub") return STAND_IN_TOKENS;
  const longest = (model === null ? null : lookupModelPrice(model)?.maxOutputTokens) ?? UNKNOWN_MODEL_TOKENS;
  return Math.min(longest, hasOwnLength(provider) ? USUAL_TOKENS : chosenRoom(place.length));
}
