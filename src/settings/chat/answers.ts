/**
 * What the settings of src/settings/register/think.ts do. The program of a chat reads them from the signed record of the
 * chat (src/acp/acpPersonChat.ts), so a chat keeps what it started with. A chat that records nothing works as AMC decides.
 */
import { canSummarise, type SummaryWish } from "../../llm/thinkingSummary.js";
import { settingsFrom } from "../settingsStore.js";
import type { SettingValue } from "../settingTypes.js";
import type { ChatOptions } from "./option.js";

export interface Answers {
  readonly summary: SummaryWish;
}

export function answersOf(recorded: Readonly<Record<string, SettingValue>>): Answers {
  const chosen = settingsFrom(recorded, {});
  return { summary: chosen.get("chat.summary") };
}

/** The program reads the value itself, so nothing goes along in its options. */
const readByProgram = (): Record<string, never> => ({});

export const ANSWERS: ChatOptions = {
  "chat.summary": {
    takes: ({ provider, model }) => {
      const values = model === null || canSummarise(provider, model) ? ["always", "never"] : [];
      return { values, known: values, why: "AMC cannot ask this AI for a summary." };
    },
    program: readByProgram
  }
};
