/** What the settings about long chats do to the program that runs a chat. */
import { createModelMetadataSnapshot } from "../../llm/modelCatalog.js";
import type { ChatAi, ChatOptions } from "./option.js";

const FORMS = ["openai-chat-completions", "openai-responses", "deepseek-chat-completions", "anthropic-messages", "gemini-generate-content"];

/** The size that the person gave for the memory of this AI. AMC's own list wins, so a name in it counts for nothing here. */
export function saidSize({ provider, model }: Pick<ChatAi, "provider" | "model">, sizes: Readonly<Record<string, string>>): number | null {
  if (model === null || !Object.hasOwn(sizes, model) || FORMS.some(form => createModelMetadataSnapshot(provider, form, model)?.contextWindowTokens)) return null;
  return Number(sizes[model]);
}

export const LONG_CHATS: ChatOptions = {
  "chat.shorten": {
    program: (_, when) => ({ early: { compactThreshold: 0.6 }, late: { compactThreshold: 0.92 }, never: { autoCompact: false }, normal: {} })[when]
  },
  "ai.memory-size": {
    // The record of a chat names its own AI only.
    narrow: (ai, sizes) => saidSize(ai, sizes) === null ? null : { [ai.model!]: sizes[ai.model!]! },
    program: (_, sizes) => Object.keys(sizes).length === 0 ? {} : { contextWindow: Number(Object.values(sizes)[0]) }
  }
};
