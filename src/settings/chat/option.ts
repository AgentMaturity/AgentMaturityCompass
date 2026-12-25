/** What a setting of one chat does: which of its values an AI takes, and how a choice reaches the program that runs the chat. */
import type { AMCNativeClientOptions } from "../../sdk/nativeAgentClient.js";
import type { SettingId, ValueOf } from "../register.js";
import type { SettingValue } from "../settingTypes.js";

export interface ChatAi {
  readonly provider: string; readonly model: string | null; readonly tools: string;
  /** Why a chat with a folder cannot have helpers in this workspace (src/studio/helpersOfChat.ts). */
  readonly noHelpers?: string | null;
  /** The minutes that one answer may take. */
  readonly answerMinutes?: number;
  /** The agent of the chat works with its own instruction alone (src/prompt/ownInstruction.ts). */
  readonly ownInstruction?: boolean;
}
export type Choices = Readonly<Record<string, SettingValue>>;

/** What one AI takes of a setting. */
interface Takes {
  readonly values: readonly SettingValue[];
  /** The ones a kept choice may use without asking: AMC knows that this model has them. */
  readonly known: readonly SettingValue[];
  /** The one value this AI needs here, whatever somebody chose. */
  readonly needs?: SettingValue;
  /** Why a value is missing. */
  readonly why: string;
}

/** The options of the program that a setting may set. Who may do what is never among them. */
export type ProgramOptions = Partial<Pick<AMCNativeClientOptions, "thinking" | "reasoningEffort" | "thinkingBudget" | "commandMinutes" | "commandOutputKb" | "contextWindow" | "compactThreshold" | "keepRecentSteps" | "autoCompact" | "stop">>;

interface ChatOption<K extends SettingId> {
  /** Without it, or without an answer from it, the setting works the same way with every AI. */
  readonly takes?: (ai: ChatAi) => Takes | undefined;
  /** The part of a kept value that is about this AI, or null when none is. Only that part goes into the record of the chat. */
  readonly narrow?: (ai: ChatAi, value: ValueOf<K>) => ValueOf<K> | null;
  readonly program: (provider: string, value: ValueOf<K>) => ProgramOptions;
}
export type ChatOptions = { readonly [K in SettingId]?: ChatOption<K> };
