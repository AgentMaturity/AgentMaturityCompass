/**
 * What the settings of src/settings/register/think.ts do. The program of a chat reads them from the signed record of the
 * chat (src/acp/acpPersonChat.ts), so a chat keeps what it started with. A chat that records nothing works as AMC decides.
 */
import { canSummarise, type SummaryWish } from "../../llm/thinkingSummary.js";
import { settingsFrom } from "../settingsStore.js";
import type { SettingValue } from "../settingTypes.js";
import { isPersonOnlyProvider } from "../../llm/studioProviders.js";
import type { ChatAi, ChatOptions } from "./option.js";

export interface Answers {
  readonly summary: SummaryWish;
  /** Minutes, or null: AMC decides. */
  readonly patience: number | null;
  readonly effort: string;
  /** How often AMC asks again. */
  readonly retries: number;
}

export function answersOf(recorded: Readonly<Record<string, SettingValue>>): Answers {
  const chosen = settingsFrom(recorded, {});
  const patience = chosen.get("chat.patience");
  return { summary: chosen.get("chat.summary"), patience: patience === "auto" ? null : Number(patience), effort: chosen.get("chat.effort"), retries: chosen.get("chat.retries") };
}

/** The program reads the value itself, so nothing goes along in its options. */
const readByProgram = (): Record<string, never> => ({});

/** Where AMC asks a fixed number of times, whatever the person usually wants (src/studio/nativeTaskLaunch.ts). */
function fixedTries({ provider, tools, background }: ChatAi): { readonly values: readonly []; readonly known: readonly []; readonly why: string } | undefined {
  const why = isPersonOnlyProvider(provider) ? "AMC decides this here."
    : tools === "web" || background === true ? "Here AMC asks once, so that nothing is paid twice." : null;
  return why === null ? undefined : { values: [], known: [], why };
}

export const ANSWERS: ChatOptions = {
  "chat.summary": {
    takes: ({ provider, model }) => {
      const values = model === null || canSummarise(provider, model) ? ["always", "never"] : [];
      return { values, known: values, why: "AMC cannot ask this AI for a summary." };
    },
    program: readByProgram
  },
  "chat.patience": { program: readByProgram },
  "chat.retries": { takes: fixedTries, program: (_, maxRetries) => ({ maxRetries }) },
  "chat.longest-pause": { takes: fixedTries, program: (_, seconds) => ({ retryMaxProviderDelayMs: seconds * 1000 }) }
};
