import type { AnswerFlags } from "./nativeChatDefaults.js";
import type { NativeChatProfileOptions } from "./nativeChatProfile.js";

/** What a person can say when a chat of the terminal begins. */
export interface NativeChatOptions extends NativeChatProfileOptions, AnswerFlags, Partial<Record<"commandMinutes" | "commandOutputKb" | "onlyTools" | "thinking" | "reasoningEffort" | "thinkingBudget" | "effort", string | undefined>> {
  readonly validationConfig?: string;
  readonly validationConfigSha256?: string;
  readonly validationRepair?: string;
  readonly validate?: readonly string[];
  readonly verifyOnStop?: boolean;
  readonly extension?: readonly string[];
  readonly extensionPin?: readonly string[];
  /** One reviewed config per server; each grant keeps its signed action class. */
  readonly mcpConfig?: readonly string[];
  readonly mcpConfigSha256?: readonly string[];
  /** Scoped server ids (SH-EXT-02), resolved to paths and pins before the review. `false` is `--no-mcp`. */
  readonly mcp?: readonly string[] | false;
  readonly approveTools?: string;
  readonly approveRisk?: string;
  /** SH-SANDBOX-04: forwarded verbatim to every turn's child run, which validates and composes it. */
  readonly approvalMode?: string;
  readonly tools?: string;
  readonly unsafeUnconfinedShell?: boolean;
  readonly trustWorkspace?: boolean;
  readonly webSearchSearxng?: string;
  readonly maxTokens?: string;
  /** `--set name=value`: chat settings for this start only (docs/SETTINGS.md). */
  readonly set?: readonly string[];
  readonly maxSteps?: string;
  readonly contextWindow?: string;
  readonly compactThreshold?: string;
  readonly keepRecentSteps?: string;
  readonly autoSummary?: boolean;
  readonly autoCompact?: boolean;
  /** `--stop`: limits over the whole session, as `agent-loop run` takes them. */
  readonly stop?: readonly string[];
  readonly session?: string;
  readonly forkFrom?: string;
  /** `--continue` beside an open window: the copy goes on as its chat was begun. Only AMC sets it (nativeChatContinue.ts). */
  readonly asBegun?: true;
  /** What the person wrote behind `amc chat`: it is asked first. */
  readonly question?: string;
  /** HP-08: start in plan mode; /plan turns it on or off for the next task. */
  readonly plan?: boolean;
}

/** Where a chat of the terminal writes its lines, and how it says that it ended badly. */
export interface NativeChatIo {
  readonly log: (line: string) => void;
  readonly error: (line: string) => void;
  readonly fail: () => void;
}
