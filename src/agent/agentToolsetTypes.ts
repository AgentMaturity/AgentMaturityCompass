/** What an agent's tools are composed from, and what comes out (agentToolset.ts). */
import type { PersonBackground } from "./nativeBackground.js";
import type { NativeTerminalHostOptions } from "../terminal/nativeTerminal.js";
import type { CommandLimits } from "./commandLimits.js";
import type { ExplicitShellOptIn, NativeShellReadiness } from "../sandbox/nativeShellGate.js";
import type { WebSearchProvider } from "../tools/builtin/webSearchTool.js";
import type { AskUserAnswerer } from "../tools/builtin/askUserTool.js";
import type { FileCheckpointWriter } from "../tools/builtin/fileCheckpoint.js";
import type { FullCaptureWriter } from "../tools/builtin/fullCapture.js";
import type { HandOver } from "./handOver.js";
import type { SkillSessionGuard } from "../skills/skillSessionGuard.js";
import type { GovernedSkill } from "../skills/skillTiers.js";
import type { FileBoundary } from "../tools/toolTypes.js";
import type { ApprovalMode } from "../approvals/approvalModes.js";
import type { ToolPipeline } from "../tools/toolPipeline.js";
import type { ActionClass } from "../types.js";
import type { ToolRegistry } from "../tools/toolRegistry.js";
import type { SubagentCapability } from "./delegateTool.js";
import type { AgentToolSeam } from "./toolSeam.js";
import type { NativeHookRuntime } from "../extensions/nativeHookRuntime.js";
import type { NativeToolCapability } from "./nativeToolCapabilities.js";
import type { ToolsetReadiness } from "./toolsetReadiness.js";

export interface AgentToolsetOptions {
  /** Explicit interactive authority; an argv-bound bash approval cannot supply this grant. */
  readonly nativeTerminal?: NativeTerminalHostOptions;
  /** Composed with the workspace's trusted `.amc/hooks.json` command hooks (SH-EXT-01) inside this function. */
  readonly extensionHooks?: NativeHookRuntime;
  readonly workspace: string;
  /** HP-36 third review: passed to the pipeline as the file tools' boundary (an eval attempt's folder). */
  readonly fileBoundary?: FileBoundary;
  readonly agentId: string;
  /** Immutable reviewed tool scope, enforced on the execution guard's exact signed snapshot. */
  readonly expectedToolsDigest?: string;
  /** The copy of the folder that the chat works in: its files are the only ones, and `copyTools` its only tools (src/tools/chatCopy.ts). */
  readonly folderCopy?: string | undefined;
  /** Optional exact names within the reviewed signed scope, independent of the model's instructions. */
  readonly toolNames?: readonly string[];
  readonly journalAllCalls?: true;
  /** Reviewed implementations mounted by this caller after composition; never inferred from arbitrary policy names. */
  readonly additionalCapabilities?: readonly NativeToolCapability[];
  /** Tools that a person chose for this chat beside its fixed list. Each one must also stand in additionalCapabilities. */
  readonly chosenBesideList?: readonly string[];
  /** `code` collapses every direct call onto `run_code`. */
  readonly mode?: "native" | "code";
  /** Values scrubbed from tool output, e.g. a live lease. */
  readonly scrubValues?: readonly string[];
  /**
   * A signed lease the composer minted for this runtime (P1-67: a Studio native task). Under a compiled plan whose
   * `identity-binding` requires a lease (L0-IDN-01) every call binds it; otherwise it is unused. Scrubbed from output.
   */
  readonly leaseToken?: string;
  /** Explicit operator acceptance of an unconfined macOS shell (P0-06); ignored on Linux and refused elsewhere. */
  readonly unconfinedShell?: ExplicitShellOptIn;
  readonly commandLimits?: CommandLimits | undefined;
  /** Set only for a delegated child: the parent's decision (null when unknown), which the child can never widen. */
  readonly parentShell?: NativeShellReadiness | null;
  /**
   * The operator's approval mode (SH-SANDBOX-04). Only `plan` changes the toolset: every EXECUTE outside READ_ONLY
   * enters as SIMULATE, composed with the signed Action Policy's own narrowing (never wider than either). A delegated
   * child is composed under its parent's mode.
   */
  readonly approvalMode?: ApprovalMode;
  /** HP-25: a delegated child's definition names the only skills its `skill.load` offers. */
  readonly skillAllow?: readonly string[];
  /**
   * Enables the `delegate` tool (P6.1a).
   *
   * Absent means an agent that cannot delegate, which is the default: delegation
   * is a capability a caller grants, not one every toolset has. It carries the
   * caller's `DelegationIdentity` because depth cannot be read from `agentId` —
   * every run in a chain shares `governedAs` by design.
   */
  readonly subagents?: SubagentCapability;
  /**
   * Set only for a delegated child: its run id, its place in the chain and its scope, recorded in every authorization
   * record (P1-02) and rechecked there. A call outside `allowedActionClasses` is denied `scope_widened`.
   */
  readonly delegation?: {
    readonly runAs: string;
    readonly depth: number;
    /** The signed delegation packet that authorized this child. */
    readonly parentExecutionId: string | null;
    readonly allowedActionClasses?: readonly ActionClass[];
  };
  /** Human answerer for `ask_user` (P1-43). Absent: every ask_user call refuses. */
  readonly askUser?: AskUserAnswerer;
  /** The form of `ask_user` that ends the answer (./handOver.ts). */
  readonly questions?: HandOver["tool"];
  /** Current goal progress supplied by the owning scheduled run. Absent means unavailable. */
  readonly getGoal?: () => unknown;
  /** Search provider for `web_search` (P1-43). Absent: the service of the signed .amc/ais.yaml, and without one every call is denied. */
  readonly webSearchProvider?: WebSearchProvider;
  /** Skill roots `skill.load` advertises and loads from. Defaults to the workspace's own `.amc/skills`. */
  readonly skillRoots?: readonly string[];
  /** Plan mode (SH-LOOP-04): narrow the registry to READ_ONLY before any call. The names withheld are `planModeWithheld`. */
  readonly planMode?: boolean | "read";
  /**
   * The session tool evidence belongs to. REQUIRED, and deliberately so. This used to default to `toolset-${agentId}`, a session nothing ever
   * created -- so any run that actually called a tool wrote rows referencing a
   * session with no row of its own, and `verifyLedgerIntegrity` reported
   * "references missing session". The default looked reasonable at every call
   * site and was wrong at all of them, which is why there is no longer one: a
   * caller that cannot name the session its tools are running for does not know
   * what it is recording.
   */
  readonly sessionId: string;
  /**
   * The live session writer, when the caller has one.
   *
   * Supplied, tool evidence joins the session SPINE and the session stays
   * anchorable. It is required for an owned native session: the raw ledger
   * correctly refuses unfenced writes to that session. Without a native
   * session, legacy callers can still record through the raw ledger; those
   * rows do not establish an anchorable native session.
   *
   * Optional rather than required because a toolset is legitimately built
   * without a session in tests and in the code-mode confinement probes, and a
   * required parameter there would be a session invented to satisfy a signature.
   */
  readonly recorder?: {
    recordProjectedEvidence(row: {
      readonly eventType: "audit" | "metric" | "stdout";
      readonly payload: string;
      readonly meta: Record<string, unknown>;
    }): unknown;
    /** Throws when the writer can no longer append (e.g. closed); checked before every tool body (P1-78). */
    assertWritable?(): void;
    /** HP-06: keeps a file's prior bytes as an encrypted spill object; absent, the file tools keep none. */
    retainFileCheckpoint?: FileCheckpointWriter["retainFileCheckpoint"];
    readEvents?: FileCheckpointWriter["readEvents"];
    retainOversizeInput?: FullCaptureWriter["retainOversizeInput"]; // HL-20: bash keeps a call's whole output past the cap; absent, none
  };
}

export interface AgentToolset {
  readonly seam: AgentToolSeam;
  readonly registry: ToolRegistry;
  readonly pipeline: ToolPipeline;
  /** The commands that run on in the background, for the person of the chat. */
  readonly background: PersonBackground;
  readonly readiness: ToolsetReadiness;
  /** The tool names plan mode withheld at construction, or null when the toolset is not in plan mode. */
  readonly planModeWithheld: readonly string[] | null;
  /**
   * Release the evidence handle this toolset holds.
   *
   * Explicit rather than implicit: the recorder keeps one ledger open for the
   * run, and a caller that forgot to close would leak a SQLite handle per
   * agent. Safe to call more than once.
   */
  hasOwnedWork(): boolean;
  shutdown(): Promise<boolean>;
  close(): void | Promise<void>;
  /**
   * Define the delegation tools over a capability composed after construction (the CLI root gets its capability from
   * the kernel once the session exists). A child toolset passes `subagents` instead; both define the same tools.
   */
  grantSubagents(capability: SubagentCapability): void;
  /** Writes one audit row to this session's evidence; throws when it cannot. MCP stdio restarts record through it. */
  readonly recordAudit?: (receipt: Record<string, unknown>) => string | null;
  /** HP-29: the session's skill guard; every load path checks a skill against it at use. */
  readonly skillGuard?: SkillSessionGuard;
  /** HP-29: record a person's `/name` load (written with the next model request, or at once with `now`). */
  recordSkillLoad?(skill: GovernedSkill, now?: "now", nameAlone?: boolean): void;
  /** The composed `ask_user` answerer and the current session; absent when no human is reachable. MCP elicitation asks through it. */
  readonly humanQuestion?: { readonly answerer: AskUserAnswerer; sessionId(): string };
}
