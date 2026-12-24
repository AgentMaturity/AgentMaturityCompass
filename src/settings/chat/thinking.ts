import { effortLevels } from "../../llm/effortLevels.js";
import { effortFlags } from "../../llm/reasoningParams.js";
import type { ValueOf } from "../register.js";
import type { ChatAi, ChatOptions } from "./option.js";

/** OpenAI's older and newer way lead to the same AI. */
const companyOf = (provider: string): string => provider === "openai-responses" ? "openai" : provider;

/** The level in the last line for this AI (`ai.effort`): company, "/", model, a space, level. */
function levelFor({ provider, model }: ChatAi, lines: readonly string[]): ValueOf<"chat.effort"> | undefined {
  const start = `${companyOf(provider)}/${model ?? ""} `, line = lines.filter(one => one.startsWith(start)).at(-1);
  return line?.slice(start.length) as ValueOf<"chat.effort"> | undefined;
}

export const THINKING: ChatOptions = {
  "chat.effort": {
    takes: ({ provider, model }) => {
      const { offered, known, usual } = effortLevels(provider, model);
      if (offered.length === 0) return { values: [], known, why: "AMC cannot set this for this AI yet. The AI decides by itself." };
      return { values: offered, known, ...(usual === null ? {} : { usual }), why: known.length < offered.length ? "AMC does not know which levels this model has. Choose one for this chat to try it." : "This AI does not have every level." };
    },
    ownIn: "ai.effort",
    own: (ai, kept) => levelFor(ai, kept.get("ai.effort")),
    program: (provider, effort) => effort === "auto" ? {} : effortFlags(provider, effort)
  }
};
