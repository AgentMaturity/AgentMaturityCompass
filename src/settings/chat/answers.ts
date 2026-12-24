/**
 * What the settings of src/settings/register/think.ts do. The program of a chat reads them from the signed record of the
 * chat (src/acp/acpPersonChat.ts), so a chat keeps what it started with. A chat that records nothing works as AMC decides.
 */
import { limitInDollars } from "../../budgets/answerRoom.js";
import { canKeepLonger } from "../../llm/request/cacheRetentionEncoders.js";
import { canSummarise, type SummaryWish } from "../../llm/thinkingSummary.js";
import type { FineValues } from "../../llm/fineValues.js";
import { fineValues } from "./fine.js";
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
  /** The fine values that somebody chose (./fine.ts). */
  readonly fine: FineValues;
}

export function answersOf(recorded: Readonly<Record<string, SettingValue>>): Answers {
  const chosen = settingsFrom(recorded, {});
  const patience = chosen.get("chat.patience");
  return { summary: chosen.get("chat.summary"), patience: patience === "auto" ? null : Number(patience), effort: chosen.get("chat.effort"), retries: chosen.get("chat.retries"), fine: fineValues(id => chosen.get(id)) };
}

/** The program reads the value itself, so nothing goes along in its options. */
const readByProgram = (): Record<string, never> => ({});

/** Where AMC asks a fixed number of times, whatever the person usually wants (src/studio/nativeTaskLaunch.ts). */
function fixedTries({ provider, tools, background }: ChatAi): { readonly values: readonly []; readonly known: readonly []; readonly why: string } | undefined {
  const why = isPersonOnlyProvider(provider) ? "AMC decides this here."
    : tools === "web" || background === true ? "Here AMC asks once, so that nothing is paid twice." : null;
  return why === null ? undefined : { values: [], known: [], why };
}

/** Where nothing may be added to what AMC asks, or where the longer time has no price that AMC knows. */
function keepingLonger(ai: ChatAi): { readonly values: readonly string[]; readonly known: readonly string[]; readonly why: string } {
  const { provider, model, tools, background, workspace, agentId } = ai;
  const why = provider !== "anthropic" && !/^openai(?:-responses)?$/.test(provider) ? "This AI looks after it by itself."
    : model !== null && !canKeepLonger(provider, model) ? "AMC cannot set this for this AI yet. It looks after it by itself."
    : tools === "web" ? "A chat with the web keeps the usual time."
    : background === true ? "Work in the background keeps the usual time."
    : workspace !== undefined && agentId !== undefined && limitInDollars(workspace, agentId) ? "This workspace has a limit in dollars, so AMC keeps the usual time." : null;
  const values = why === null ? ["longer"] : [];
  return { values, known: values, why: why ?? "" };
}

export const ANSWERS: ChatOptions = {
  "chat.summary": {
    takes: ({ provider, model, private: secret }) => {
      // OpenAI sends its summary inside the item that goes back with the next question. That stands in a signed row, which nobody can take out.
      if (secret && /^openai(?:-responses)?$/.test(provider)) return { values: [], known: [], why: "A private chat has no summary from GPT, because AMC could not delete it with the chat." };
      const values = model === null || canSummarise(provider, model) ? ["always", "never"] : [];
      return { values, known: values, why: "AMC cannot ask this AI for a summary." };
    },
    program: readByProgram
  },
  "chat.patience": { program: readByProgram },
  "chat.cache": { takes: keepingLonger, program: (_, kept) => kept === "longer" ? { cacheRetention: "long" } : {} },
  "chat.retries": { takes: fixedTries, program: (_, maxRetries) => ({ maxRetries }) },
  "chat.longest-pause": { takes: fixedTries, program: (_, seconds) => ({ retryMaxProviderDelayMs: seconds * 1000 }) }
};
