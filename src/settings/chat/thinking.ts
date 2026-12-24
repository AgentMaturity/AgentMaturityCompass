import { effortLevels, mustNotThink } from "../../llm/effortLevels.js";
import { effortFlags } from "../../llm/reasoningParams.js";
import type { ChatOptions } from "./option.js";

export const THINKING: ChatOptions = {
  "chat.effort": {
    takes: ({ provider, model, tools }) => {
      const { offered, known } = effortLevels(provider, model, tools);
      if (mustNotThink(provider, tools)) return { values: offered, known, needs: "off", why: "DeepSeek can think only in a chat that uses a folder." };
      if (offered.length === 0) return { values: [], known, why: "AMC cannot set this for this AI yet. The AI decides by itself." };
      return { values: offered, known, why: known.length < offered.length ? "AMC does not know which levels this model has. Choose one for this chat to try it." : "This AI does not have every level." };
    },
    program: (provider, effort) => effort === "auto" ? {} : effortFlags(provider, effort)
  }
};
