/** What the settings about long chats do to the program that runs a chat. */
import { createModelMetadataSnapshot } from "../../llm/modelCatalog.js";
import { TURN_GUARD_DEFAULTS } from "../../agent/turnGuards.js";
import { hasOwnLength } from "../../llm/chatOutputLimit.js";
import type { ChatAi, ChatOptions } from "./option.js";

const FORMS = ["openai-chat-completions", "openai-responses", "deepseek-chat-completions", "anthropic-messages", "gemini-generate-content"];

/** The size that the person gave for the memory of this AI. AMC's own list wins, so a name in it counts for nothing here. */
export function saidSize({ provider, model }: Pick<ChatAi, "provider" | "model">, sizes: Readonly<Record<string, string>>): number | null {
  if (model === null || !Object.hasOwn(sizes, model) || FORMS.some(form => createModelMetadataSnapshot(provider, form, model)?.contextWindowTokens)) return null;
  return Number(sizes[model]);
}

/** Whether AMC can say what one request to this AI costs. Two prices for one day (a peak) are none that it can add up. */
export function knowsPrice({ provider, model }: Pick<ChatAi, "provider" | "model">): boolean {
  return model !== null && FORMS.some(form => { const pricing = createModelMetadataSnapshot(provider, form, model)?.pricing; return pricing != null && !pricing.peak; });
}
const NO_PRICE = { values: [], known: [], why: "AMC does not know what this AI costs. Choose a number of tokens." };

export const LONG_CHATS: ChatOptions = {
  "chat.stop-usd": { takes: ai => knowsPrice(ai) ? undefined : NO_PRICE, program: (_, dollars) => dollars === null ? {} : { stop: [`max-cost-usd:${dollars}`] } },
  "chat.stop-tokens": { program: (_, tokens) => tokens === null ? {} : { stop: [`max-tokens:${tokens}`] } },
  // The length is a number of the chat itself, beside its steps (nativeTaskService.ts), and no option of its program.
  "chat.max-tokens": { takes: ({ provider }) => hasOwnLength(provider) ? { values: [], known: [], why: "The length of an answer is fixed for this AI." } : undefined, program: () => ({}) },
  "rules.repeats": { program: (_, times) => times === null || times === TURN_GUARD_DEFAULTS.repeatedCalls ? {} : { stop: [`repeated-calls:${times}`] } },
  "rules.refusals": { program: (_, times) => times === null || times === TURN_GUARD_DEFAULTS.denials ? {} : { stop: [`denials:${times}`] } },
  "chat.shorten": {
    program: (_, when) => ({ early: { compactThreshold: 0.6 }, late: { compactThreshold: 0.92, keepRecentSteps: 6 }, never: { autoCompact: false }, normal: {} })[when]
  },
  "ai.memory-size": {
    // The record of a chat names its own AI only.
    narrow: (ai, sizes) => saidSize(ai, sizes) === null ? null : { [ai.model!]: sizes[ai.model!]! },
    program: (_, sizes) => Object.keys(sizes).length === 0 ? {} : { contextWindow: Number(Object.values(sizes)[0]) }
  }
};
