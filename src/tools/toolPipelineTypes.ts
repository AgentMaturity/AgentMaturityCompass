import type { ActionJournal } from "../actions/actionJournal.js";
import type { AuthorizationContext, AuthorizationIntentResult } from "../actions/authorize.js";
import type { ActionClass } from "../types.js";
import type { ToolRegistry } from "./toolRegistry.js";
import type { RecordedToolCall, ToolDenial, ToolExecution, ToolMode, ToolOutcome, FileBoundary } from "./toolTypes.js";

/** The pipeline's composition and call types (moved out of toolPipeline.ts unchanged, so that file keeps room under its cap). */

/** Answers "may this call proceed", asked before guards. */
export type ToolApprovalAsker = (execution: ToolExecution) => Promise<ToolApprovalAnswer>;

/**
 * Three-valued on purpose. `unavailable` is what a missing or broken answerer
 * produces, and it denies — an approval nobody answered is not a grant.
 */
export type ToolApprovalAnswer = "allow" | "deny" | "unavailable";

/** Rewrites output after the body. Cannot change whether the call was denied. */
type ToolOutputFilter = (output: string, execution: ToolExecution) => string;

/**
 * `native` is one tool call per turn. `code` collapses every direct call onto
 * `run_code`, which dispatches the rest as SUB-CALLS through this same
 * pipeline.
 */
type ToolDispatchMode = "native" | "code";

/** Approvals named by trusted composition: the approval gate, the pipeline's own gate stage, ToolHub. */
export interface ToolAuthority {
  readonly approvalRequestIds: readonly string[];
}

/**
 * An approval gate composed in front of this pipeline (P1-02). Once one is bound, a call it gates in an authorized
 * class needs a signed approval named through `authority`, whatever path the call took, and a Code Mode sub-call is
 * asked on its own instead of riding on the `run_code` approval.
 */
export interface BoundApprovalGate {
  /** Whether the gate asks about this call, by name and signed class (SH-SANDBOX-04 modes gate by class). */
  gates(call: { readonly name: string; readonly actionClass: ActionClass }): boolean;
  /** Asks about one sub-call: the signed grants, a refusal, or a change that calls for another check. */
  ask(execution: ToolExecution, intent: AuthorizationIntentResult | null): Promise<ToolAuthority | { readonly refused: string } | { readonly listChanged: true } | null>;
  /** HP-28: a person can answer a question this gate would not have asked (a PermissionRequest hook's "ask"). */
  readonly forcedQuestions?: boolean;
  /** The words of the signed rule that lets this call run without the question, or null. Only a chat of AMC has one. */
  readonly signedRule?: (call: Pick<ToolExecution, "name" | "arguments">) => string | null;
}

export interface ToolPipelineInit {
  /** Whether a signed rule takes no question away in this chat any more (src/enforce/ownChatInput.ts). */
  readonly asksAgain?: () => boolean;
  /** Bounded asynchronous guard preparation; synchronous guards still decide after every wait. */
  readonly prepareGuards?: (execution: ToolExecution) => Promise<void>;
  /** HP-28 PermissionRequest hooks, after every guard passed and before a person is asked; never an allow. */
  readonly beforeAsk?: (execution: ToolExecution, gated: boolean) => Promise<ToolDenial | "ask" | null>;
  /** HP-28: whether a PermissionRequest handler's matcher matches this tool (so calls no gate asks about consult it). */
  readonly permissionHooksFor?: (toolName: string) => boolean;
  readonly registry: ToolRegistry;
  readonly workspace: string;
  /** Passed to every call as `ToolExecution.fileBoundary` (HP-36 third review). */
  readonly fileBoundary?: FileBoundary;
  /** Defaults to `native`. */
  readonly mode?: ToolDispatchMode;
  /** Omitted means no tool requires approval in this composition. */
  readonly approve?: ToolApprovalAsker;
  /** Action classes that must be approved before guards are consulted. */
  readonly approvalRequiredFor?: ReadonlySet<string>;
  readonly filters?: readonly ToolOutputFilter[];
  /** Called exactly once per call, after the outcome is final; a visibility refusal is recorded too (P1-78). */
  readonly record?: (execution: RecordedToolCall, outcome: ToolOutcome) => void;
  /** Classes whose calls are bound to an authorization record and rechecked before the body. A function is read at each call, so a chat that is open follows rules signed since. */
  readonly authorizeClasses?: ReadonlySet<string> | (() => ReadonlySet<string>);
  /** Authorized classes that need a signed approval through `authority` even with no gate bound (hooks, ToolHub). */
  readonly boundApprovalRequiredFor?: ReadonlySet<string>;
  /** Read per call: why this call needs a signed approval whatever a gate asks about, by the organisation floor (HP-22) or the agent's own rules, or null. */
  readonly managedApproval?: (draft: ToolExecution) => string | null;
  /** Who is acting, for the record. Read per call, because the CLI binds its session after composing. */
  readonly authorizationContext?: () => Omit<AuthorizationContext, "authority">;
  /**
   * The action journal (P1-03), read when a journaled call enters, so a composition can open it on first use. Calls in
   * the authorized classes are journaled. A journal that cannot be read or opened denies the call `journal_unavailable`.
   */
  readonly journal?: () => ActionJournal;
  /**
   * The mode a call enters with (AXR-02: the signed Action Policy's downgrade). It can only turn EXECUTE into SIMULATE.
   * `approved` says the call is bound to a person's approval (carried, or asked by a bound gate before it binds); only
   * an authorized class gets it, so the authorization stage rechecks that approval against the call before the body.
   */
  readonly narrowMode?: (call: { readonly name: string; readonly agentId: string; readonly actionClass: ActionClass; readonly requestedMode: ToolMode;
    readonly approved: boolean }) => ToolMode;
}

export interface ToolCallInput extends Pick<ToolExecution, "argumentCoercions"> {
  /** Trusted native session step that owns any work this call starts. */
  readonly ownerStep?: ToolExecution["ownerStep"];
  /** See `ToolExecution.background`. Trusted composition only. */
  readonly background?: ToolExecution["background"];
  /** The turn's cancellation signal, for a body long enough to need one. */
  readonly signal?: AbortSignal;
  /** See `ToolExecution.onApprovalWait`. */
  readonly onApprovalWait?: (waiting: boolean) => void;
  readonly name: string;
  readonly agentId: string;
  readonly arguments: Record<string, unknown>;
  readonly requestedMode: ToolMode;
  readonly callId?: string;
  readonly rootCallId?: string;
  readonly parentToken?: string | null;
  /** Set only by trusted composition, after an approval was granted. Arguments never grant anything. */
  readonly authority?: ToolAuthority;
  /** Trusted narrowing guard after all approval waits and immediately before the body; null alone permits dispatch. */
  readonly beforeEffect?: () => string | null;
  /** Trusted composition only (UX-03): the guards' early refusal, recorded as this call's denial. */
  readonly refusedBeforeApproval?: ToolDenial;
  /** Trusted composition only (HP-14): why the call's arguments cannot be read as one call; recorded as a failed call. */
  readonly argumentRefusal?: string;
}

/** The guard label a PermissionRequest refusal carries in the call's record (HP-28). */
export const PERMISSION_HOOK_LABEL = "hooks.json PermissionRequest";
/** HP-28 review M4: a hook's "ask" that nobody can answer is refused at once, never left pending. */
export const NOBODY_TO_ASK: ToolDenial = Object.freeze({ stage: "guard", guardLabel: "PermissionRequest ask: nobody to answer", // AMC's words, not fenced
  reason: "a PermissionRequest hook asked for a person's decision, but nobody here can answer it (no approval gate, or a run with no terminal); the call was not run. In unattended runs, have the hook answer deny" });
