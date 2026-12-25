import { FINE_LIMITS } from "../../llm/fineValues.js";
import type { Setting } from "../settingTypes.js";

const { temperature, topP, topK, seed } = FINE_LIMITS;
const fine = { group: "ai", chat: true, pro: true, takesEffect: "chat" } as const;

/** How freely an AI chooses its words. src/llm/fineValues.ts says which AI uses which value. */
export const FINE_SETTINGS = {
  "chat.temperature": {
    ...fine, title: "Temperature", find: "temperature creative exact random sampling",
    help: "Low makes answers more alike and exact, while high adds variety. Leave it empty to let the AI decide. Claude, Gemini and the newest GPT take no temperature.",
    control: { kind: "number", min: temperature.min, max: temperature.max, step: temperature.step, default: null, empty: "Automatic" }
  },
  "chat.top-p": {
    ...fine, title: "Top-p", find: "top p nucleus sampling",
    help: "The AI chooses only among its likeliest words, up to this share. Change this or the temperature, not both.",
    control: { kind: "number", min: topP.min, max: topP.max, step: topP.step, default: null, empty: "Automatic" }
  },
  "chat.top-k": {
    ...fine, title: "Top-k", find: "top k sampling",
    help: "The AI chooses only among this many of its likeliest words.",
    control: { kind: "number", min: topK.min, max: topK.max, unit: "words", default: null, empty: "Automatic" }
  },
  "chat.seed": {
    ...fine, title: "Seed", find: "seed repeat same answer reproducible",
    help: "The same seed can give the same answer again. The company does not promise it.",
    control: { kind: "number", min: seed.min, max: seed.max, default: null, empty: "Automatic" }
  }
} as const satisfies Record<string, Setting>;
