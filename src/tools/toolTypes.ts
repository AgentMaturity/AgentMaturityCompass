import type { AuthorizationRecordV1 } from "../actions/authorizationRecord.js";
import type { ReceiptState } from "../actions/receiptStates.js";
import type { OutputDigest } from "../dataflow/tokenizer.js";
import type { ActionClass } from "../types.js";

/**
 * The tool-execution contract (P4.1, ADR-4).
 *
 * Two properties in this file are load-bearing and everything else follows
 * from them:
 *
 * 1. `ToolGuard` returns a denial reason or nothing. There is no allow
 *    inhabitant, so no ordering of guards can turn a denial back into
 *    permission. Monotonicity is a property of the TYPE, not of a rule the
 *    pipeline has to remember to apply — which is the only version of it that
 *    survives someone adding a guard later.
 *
 * 2. `ToolOutcome` keeps its failure facts in separate fields. A process that
 *    exceeded its deadline AND exited 143 reports both; a denial is not
 *    encoded as a magic exit code. Collapsing these into one status enum is
 *    how "it was denied" and "it failed" become indistinguishable in evidence
 *    six months later.
 */

/** Simulation runs the tool's shape without its effect. */
export type ToolMode = "SIMULATE" | "EXECUTE";

/**
 * A call as the pipeline sees it.
 *
 * `arguments` is deep-frozen before any listener or guard observes it. A guard
 * that could edit arguments would be deciding on one call and running another,
 * and the evidence would describe the first.
 */
/**
 * HP-36 fourth review: a folder file tools are confined to, with the device and inode saved when it was made (decimal
 * strings). The identity is the authority at use: a folder replaced at that path is refused, never followed.
 */
export interface FileBoundary { readonly path: string; readonly dev: string; readonly ino: string }

export interface ToolExecution {
  /** Correlation token minted by the registry when the call enters. */
  readonly token: string;
  readonly callId: string;
  /** A command that runs on beside other changes, for at most this long. Only nativeBackground.ts sets it, never an argument. */
  readonly background?: Readonly<{ timeoutMs: number }>;
  /** Trusted native step identity; never taken from model arguments. */
  readonly ownerStep?: Readonly<{ sessionId: string; turn: number; step: number; callId: string }>;
  /**
   * Set only on the guards' early look before anyone is asked (UX-03), with the mode the call runs with once approved;
   * hooks are told it is a pre-approval check, and the budget guard refuses an EXECUTE whose budget is spent, reserving nothing.
   */
  readonly preApproval?: Readonly<{ mode: ToolMode }>;
  /** The originating call, for sub-calls dispatched from inside a tool. */
  readonly rootCallId: string;
  readonly name: string;
  readonly agentId: string;
  readonly workspace: string;
  /**
   * HP-36 third review: when set, the file tools resolve every path inside this folder (under the workspace) and refuse
   * the rest, in the same resolution that produces the path they open. An eval attempt passes its attempt folder.
   */
  readonly fileBoundary?: FileBoundary;
  readonly actionClass: ActionClass;
  readonly requestedMode: ToolMode;
  readonly effectiveMode: ToolMode;
  /** The signed rule in whose place nobody was asked (src/rules/commandQuestions.ts). The pipeline sets it, never a caller. */
  readonly signedRule?: string;
  readonly arguments: Readonly<Record<string, unknown>>;
  /** Token of the enclosing call, or null at the top of a chain. */
  readonly parentToken: string | null;
  /** HP-14: how the model's arguments were coerced before anything read them (field and types, never a value). */
  readonly argumentCoercions?: readonly ArgumentCoercion[];
  /**
   * Guard labels composed for this call (P5.2a evidence binding). Optional so
   * a pipeline built without a registry — every existing test fixture — stays
   * valid; absent means "unknown", never "none applied".
   */
  readonly appliedGuards?: readonly string[];
  /**
   * The turn's cancellation signal, when the caller had one.
   *
   * Most tool bodies finish fast enough not to care. `workflow` does: one call
   * can spawn up to MAX_PLAN_NODES delegations, and without this a cancelled
   * turn would leave a whole plan running with nothing able to stop it -- which
   * would make the force-settle cancellation built for exactly that case
   * unreachable from the only surface that fans out.
   */
  readonly signal?: AbortSignal;
  /** Told when this call starts (true) and stops (false) waiting on an approval; Code Mode pauses its wall clock (DXB-20). */
  readonly onApprovalWait?: (waiting: boolean) => void;
  /**
   * The authorization record bound for this call (P1-02), present for an authorized class once it binds. Rechecked
   * after the guards; the body and the recorder see the same record, its id and its digest.
   */
  readonly authorization?: {
    readonly authorizationId: string;
    readonly digest: string;
    readonly record: AuthorizationRecordV1;
  };
  /** The record's execution id (P1-04), present once a record binds. */
  readonly executionId?: string;
  /** AMC's idempotency key for this execution (P1-04), for the body to pass to the system of record. */
  readonly idempotencyKey?: string;
  /** The header the signed `effects.idempotency` names when its carrier is `http-header`; the body sets it to the key. */
  readonly idempotencyHeader?: string;
}

/**
 * What a pipeline recorder sees (P1-78): an execution, or a call refused at visibility before it became one. Such a call's
 * class is the registered tool's when there is one (a direct call under code mode) and null when no tool of that name is
 * registered: a refusal is evidence too, and an unknown tool has no class to report.
 */
export type RecordedToolCall = Omit<ToolExecution, "actionClass"> & { readonly actionClass: ActionClass | null };

/**
 * A monotonic execution guard, evaluated after pre-execute policy (including
 * approval) and immediately before the tool body.
 *
 * Returning a string denies the call. Returning `undefined` leaves it
 * unchanged — NOT "allows" it, which is the distinction that makes ordering
 * irrelevant. A guard is the last word: an approval already granted upstream
 * cannot overturn a guard denial, because approval is a pre-execute concern
 * and this is not.
 */
export type ToolGuard = (execution: ToolExecution) => string | undefined;

/** A named guard, so a denial can say which rule produced it. */
export interface LabelledToolGuard {
  readonly label: string;
  readonly guard: ToolGuard;
}

/** Where a denial came from. Kept distinct so evidence can tell them apart. */
export type ToolDenialStage = "visibility" | "approval" | "guard" | "authorization";

export interface ToolDenial {
  readonly stage: ToolDenialStage;
  readonly reason: string;
  /** The guard that denied, when the stage is "guard". */
  readonly guardLabel: string | null;
}

/**
 * The result of a call, with orthogonal failure facts.
 *
 * `exitCode` is null for tools that have no such concept; it is NOT overloaded
 * to mean denial or timeout. `timedOut` is independent of `exitCode` because a
 * killed process reports both. `denied` is independent of both because a call
 * that never ran has neither.
 */
export interface ToolOutcome {
  readonly ok: boolean;
  readonly exitCode: number | null;
  readonly timedOut: boolean;
  readonly denied: ToolDenial | null;
  readonly output: string;
  readonly bytes: number;
  /** Adapter-declared effect knowledge; this does not create or replace a journal receipt. */
  readonly effect?: ToolBodyResult["effect"];
  /**
   * A journaled call's receipt state (P1-03), absent for a call outside the journaled classes. `started` means the
   * outcome could not be recorded: the execution stays in the journal for recovery and blocks this agent's journaled
   * calls. Reported state, not a claim the effect did or did not happen.
   */
  readonly action?: { readonly executionId: string; readonly state: ReceiptState; readonly evidenceComplete: boolean };
  /**
   * How evidence binds `output` (P2-02), decided once per call by the pipeline so the action receipt's outcome digest
   * and the `stdout` row carry the same form. Absent outside the pipeline: evidence then uses the plain SHA-256.
   */
  readonly outputDigest?: OutputDigest;
  /** Every file the body changed (SH-TOOLS-06c); copied from the body result, absent when it declared none. */
  readonly fileChanges?: readonly FileChange[];
  /** Said on the call's row when it ran beside a background command, or was one (toolPipeline.ts). */
  readonly beside?: "other changes did not wait for it" | "a background command was running";
  /** Pictures for the AI, copied from the body result (src/agent/toolPictures.ts). No row of the call holds their bytes. */
  readonly pictures?: readonly ToolPicture[];
  /** A refusal's name (HP-13: `ambiguous-canonical`, `canonical-budget`), copied from the body result for the audit row. */
  readonly refusal?: string;
}

/**
 * What a filesystem tool changed (P1-36): hashes and sizes of the bytes it read and wrote, and the digest of the
 * redacted diff it returned. Never the content. `beforeSha256` is null for a created file; `afterSha256` is null for a
 * deleted one; `replacements` is null for a write; `diffSha256` is null when no diff was shown.
 */
/** One HP-14 coercion: the field, and what it was read from and as ("string" to "integer", "name file_path" to "name path"). */
export interface ArgumentCoercion {
  readonly field: string;
  readonly from: string;
  readonly to: string;
}

export interface FileChange {
  readonly path: string;
  readonly beforeSha256: string | null;
  readonly afterSha256: string | null;
  readonly bytesBefore: number;
  readonly bytesAfter: number;
  readonly replacements: number | null;
  readonly diffSha256: string | null;
  readonly diffTruncated: boolean;
  /** HP-13: edits found by a canonical form, not byte for byte (1-based edit, form name). Present only when one was. */
  readonly canonicalMatches?: readonly { readonly edit: number; readonly form: string }[];
}

/** A picture that a tool read or got: its name for the AI, and its bytes. */
export interface ToolPicture { readonly name: string; readonly bytes: Buffer }

/** What a tool body receives and returns. */
export interface ToolBodyResult {
  /** Explicit application result, independent of exitCode/timedOut. */
  readonly ok: boolean;
  readonly output: string;
  readonly bytes?: number;
  readonly exitCode?: number | null;
  readonly timedOut?: boolean;
  /**
   * What the adapter knows about the effect (P1-03). `unknown` records `outcome_unknown`. Undeclared is `completed`
   * with no effect stated, except for FINANCIAL, DATA_EXPORT and IDENTITY, where it is `outcome_unknown`.
   */
  readonly effect?: "applied" | "not_applied" | "unknown";
  /** The system of record's reference for the effect, e.g. a payment id. Recorded as given. */
  readonly externalRef?: string;
  /** Every file this body wrote or deleted, for the audit row's payload (and resume, which reads it). Digests and sizes only. */
  readonly fileChanges?: readonly FileChange[];
  /** Pictures that the AI gets with its next request, when it can look at pictures. */
  readonly pictures?: readonly ToolPicture[];
  /** A refusal's name, never its text, for the audit row (HP-13). */
  readonly refusal?: string;
}

/**
 * Thrown by a body that PROVED no effect happened (the system of record refused the request, say). Any other throw
 * from a journaled body is `outcome_unknown`, because the effect may have happened before the throw.
 */
export class DefiniteFailureError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "DefiniteFailureError";
  }
}

/** The writer checked the approved file state and refused before publishing anything. */
export class ReviewedFileChanged extends DefiniteFailureError {
  constructor() { super("The file changed. Ask again."); }
}

export type ToolBody = (execution: ToolExecution) => Promise<ToolBodyResult> | ToolBodyResult;

/** One entered step owns conditional admission until its disposer runs. */
export interface ToolStepContext {
  readonly agentId: string;
  readonly turn: number;
  readonly step: number;
  readonly signal: AbortSignal;
}

export interface ToolDefinition {
  readonly name: string;
  /** Operator-declared provider name; registry identity and authorization remain canonical. */
  readonly modelAlias?: string;
  readonly actionClass: ActionClass;
  readonly description: string;
  /** This binding needs durable intent even when its action class would not normally be journaled. */
  readonly requiresActionJournal?: boolean;
  /**
   * JSON Schema for the arguments, as published to the model.
   *
   * Optional in the type and NOT optional in practice for anything a model
   * should be able to call: a tool with no published schema cannot be invoked
   * correctly, so `agentToolSeam` omits it from the catalogue rather than
   * offering something the model has no way to call. Omitting it is therefore
   * a deliberate way to register a tool that only other code dispatches.
   */
  readonly parameters?: Record<string, unknown>;
  /**
   * HP-14, opt-in: arguments that drift from `parameters` in harmless, well-known ways are coerced before validation
   * (`coerceToolArguments` in ./toolArguments.ts). `aliases` maps another name a model uses to the parameter's own name;
   * `exact` names fields never coerced in any way (a string field is never coerced, whatever this says).
   */
  readonly argumentDrift?: { readonly aliases?: Readonly<Record<string, string>>; readonly exact?: readonly string[] };
  /**
   * Presentation and invocation route, always subordinate to scope restrictions and guards.
   * Direct and deferred tools may run on either route; deferred schemas need explicit activation before offering.
   * Model-only tools run only at the top level; code-only tools run only as nested program calls.
   * Hidden tools are neither advertised nor callable through either modeled route.
   * An omitted exposure preserves ordinary programmatic dispatch, including tools with no published schema.
   */
  readonly exposure?: "direct" | "deferred" | "model-only" | "code-only" | "hidden";
  /**
   * Declared by the tool's author: whether its calls may overlap sibling calls in one step. Write-class tools always
   * run alone whatever this says; NETWORK_EXTERNAL and DATA_EXPORT tools run alone unless this says "parallel".
   */
  readonly concurrency?: "parallel" | "exclusive";
  /** Sampled once per step. Only an explicit true admits this registration for that step. */
  readonly available?: (step: ToolStepContext) => boolean | Promise<boolean>;
  readonly body: ToolBody;
}

/**
 * A visibility mask over the registry.
 *
 * `deny` wins over `allow` — a mask can only ever narrow what a scope sees, for
 * the same reason guards can only deny. Two restrictions combine by
 * intersection, never by union.
 */
export interface ToolRestriction {
  readonly allow?: ReadonlySet<string>;
  readonly deny?: ReadonlySet<string>;
}
