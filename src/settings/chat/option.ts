/** What a setting of one chat does: which of its values an AI takes, and how a choice reaches the program that runs the chat. */
import type { AMCNativeClientOptions } from "../../sdk/nativeAgentClient.js";
import type { SettingId, ValueOf } from "../register.js";
import type { Settings } from "../settingsStore.js";
import type { SettingValue } from "../settingTypes.js";

export interface ChatAi {
  readonly provider: string;
  readonly model: string | null;
  readonly tools: string;
  /** Work in the background. */
  readonly background?: boolean;
  /** Its words have to go when the person ends it. */
  readonly private?: boolean;
  /** Where the chat is. Its owner may allow less there than the AI can do. */
  readonly workspace?: string;
  /** The level of thinking, where another setting depends on it. Left out: the one that the chat gets. */
  readonly effort?: string;
  /** Whose signed numbers count for it there. */
  readonly agentId?: string;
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
  /** The value the AI takes when nobody chooses one, where its company names it. */
  readonly usual?: SettingValue;
  /** The highest of `values`, where the owner or the organisation allows less than the AI can do. A chat that holds more goes on with this one. */
  readonly highest?: SettingValue;
  /** This AI never has it, whatever else the person chooses, so the chat does not show it. */
  readonly never?: true;
  /** Why a value is missing. */
  readonly why: string;
}

/** The options of the program that a setting may set. Who may do what is never among them. */
export type ProgramOptions = Partial<Pick<AMCNativeClientOptions, "thinking" | "reasoningEffort" | "thinkingBudget" | "commandMinutes" | "commandOutputKb" | "cacheRetention" | "maxRetries" | "retryMaxProviderDelayMs"
  | "contextWindow" | "compactThreshold" | "keepRecentSteps" | "autoCompact" | "stop">>;

interface ChatOption<K extends SettingId> {
  /** Without it, or without an answer from it, the setting works the same way with every AI. */
  readonly takes?: (ai: ChatAi) => Takes | undefined;
  /** A value that the person keeps for this one AI. It counts before the usual one. */
  readonly own?: (ai: ChatAi, kept: Pick<Settings, "get">) => ValueOf<K> | undefined;
  /** The setting that holds those values. */
  readonly ownIn?: SettingId;
  /** The part of a kept value that is about this AI, or null when none is. Only that part goes into the record of the chat. */
  readonly narrow?: (ai: ChatAi, value: ValueOf<K>) => ValueOf<K> | null;
  readonly program: (provider: string, value: ValueOf<K>) => ProgramOptions;
}
export type ChatOptions = { readonly [K in SettingId]?: ChatOption<K> };
