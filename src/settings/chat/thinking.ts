import { effortLevels } from "../../llm/effortLevels.js";
import { effortFlags } from "../../llm/reasoningParams.js";
import type { ChatOptions } from "./option.js";

export const THINKING: ChatOptions = {
  "chat.effort": {
    takes: ({ provider, model }) => {
      const { offered, known, usual } = effortLevels(provider, model);
      if (offered.length === 0) return { values: [], known, why: "AMC cannot set this for this AI yet. The AI decides by itself." };
      return { values: offered, known, ...(usual === null ? {} : { usual }), why: known.length < offered.length ? "AMC does not know which levels this model has. Choose one for this chat to try it." : "This AI does not have every level." };
    },
    program: (provider, effort) => effort === "auto" ? {} : effortFlags(provider, effort)
  }
};
