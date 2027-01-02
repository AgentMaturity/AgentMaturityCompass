/**
 * What the loop needs from a tool registry, and nothing more.
 *
 * THE SPLIT. The loop owns ORDER and EVIDENCE; the seam owns EXECUTION. That is
 * why `execute` is one method: everything a governed call has to traverse —
 * pre-execute guards, approval, the sandbox, post-execute filters — goes behind
 * it in P4.1, and the loop learns nothing about any of it. What the loop keeps
 * is the part only it can do: writing the `tool/result` rows in the order the
 * model asked, and answering every call the model made.
 *
 * FULL OUTPUT, NEVER PRE-TRUNCATED. `content` is the tool's whole output.
 * `SessionService.recordToolResult` runs the spill policy over the bytes it is
 * given and mints the spill ref from what it actually wrote; a loop that
 * truncated first would make a signed row describe bytes nobody stored.
 *
 * ORTHOGONAL OUTCOME FIELDS. `outcome`, `exitCode`, `timedOut` and `denied` are
 * four independent facts, not one status with four spellings. A command that
 * exited 137 because it was killed on a deadline is `exitCode: 137` AND
 * `timedOut: true`; collapsing them loses which one an operator is looking at.
 */
import type { ToolsetHarness } from "../harness/toolsetHarness.js";
import type { NativeHookRuntime } from "../extensions/nativeHookRuntime.js";
import type { AuthorizationIntentResult } from "../actions/authorize.js";
import type { ToolSchema } from "../llm/request/requestSpec.js";
import type { ToolDispatch, ToolOutcome } from "../session/sessionTypes.js";
import type { ActionClass } from "../types.js";
import type { BoundApprovalGate, ToolAuthority } from "../tools/toolPipeline.js";
import type { ArgumentCoercion, ToolDenial, ToolPicture } from "../tools/toolTypes.js";

/** One tool call, exactly as the model asked for it. */
export interface ToolCallRequest {
  readonly callId: string;
  readonly toolName: string;
  /** Raw JSON as the model produced it. Never re-parsed by the loop. */
  readonly rawArguments: string;
  readonly sessionId: string;
  readonly turn: number;
  readonly step: number;
  /** Set for a sub-call dispatched from inside a running program (P4.5). */
  readonly parentToken: string | null;
  readonly dispatch: ToolDispatch;
  readonly signal: AbortSignal;
  /**
   * Approvals granted for THIS call (P1-02). Set only by the approval gate after a grant; the loop never sets it and
   * the model cannot reach it. The pipeline re-verifies every one against the exact call before the body runs.
   */
  readonly authority?: ToolAuthority;
  /** Set only by the approval gate (UX-03): the guards' refusal before anyone was asked, recorded as the call's denial. */
  readonly refusedBeforeApproval?: ToolDenial;
  /** Trusted narrowing guard, rechecked after approvals immediately before an effect; null alone permits dispatch. */
  readonly beforeEffect?: () => string | null;
  /** HP-14: set only by the loop when `rawArguments` are the seam's coercion of the model's text (field and types). */
  readonly argumentCoercions?: readonly ArgumentCoercion[];
  /** HP-14: set only by the loop when the arguments name one parameter twice with different values; the call fails. */
  readonly argumentRefusal?: string;
}

/** What running one tool produced. */
export interface ToolCallOutcome {
  readonly outcome: ToolOutcome;
  /** The tool's FULL output. The session's spill policy decides what is stored inline. */
  readonly content: string | Buffer;
  readonly exitCode: number | null;
  readonly timedOut: boolean;
  readonly denied: boolean;
  /**
   * The tool asserts the turn is finished — a hand-back-to-the-user tool, for
   * instance. The loop honours it instead of asking the model again only when
   * every call in the step concludes: one tool cannot erase its siblings'
   * continuation (PXA-23).
   */
  readonly concludesTurn?: boolean;
  /**
   * Text the tool wants the model to see at the next step boundary. It enters
   * through the same durable inbox a human steer does, so there is one path and
   * one audit story for "something spoke to the model between steps".
   */
  readonly additionalContext?: readonly string[];
  /** Pictures for the next step (./toolPictures.ts). They enter through the same inbox. */
  readonly pictures?: readonly ToolPicture[];
}

/** How the loop reaches a tool registry. */
export interface AgentToolSeam {
  /** Native resource cleanup before the owning writer closes or is handed off. */
  shutdown?(): Promise<boolean>;
  recheckShellCleanup?(turn: number): Promise<void>;
  hasOwnedWork?(): boolean;
  /** A background job or an open terminal this toolset started is still alive (HP-04: no check can show a pass then). */
  hasBackgroundWork?(): boolean;
  /** The same selected native extension runtime used by the toolset guard. */
  readonly extensionHooks?: NativeHookRuntime;
  /** The consented or explicitly reviewed tool policy enforced by this seam. In-process descendants inherit it. */
  readonly expectedToolsDigest?: string;
  /** The seam enforces ToolCallRequest.beforeEffect after all approval waits, at the actual effect boundary. */
  readonly supportsEffectGuard?: true;
  /** Serialize and halt before any further dispatch if permission or the outcome is uncertain. */
  readonly stopOnToolFailure?: true;
  /** HP-35: what this toolset hands the harness record (skill roots, offered skills, shell decision). */
  readonly harness?: ToolsetHarness;
  /** The entered step owns this admission through completion, failure and cancellation. */
  prepareStep?(context: { readonly turn: number; readonly step: number; readonly signal: AbortSignal }): Promise<() => void>;
  recordUnofferedCall?(request: ToolCallRequest): void;
  /** Close these tools, and the ways around them, for the rest of the session (`keepToolsClosed`). */
  withhold?(closed: readonly string[]): void;
  /**
   * The tools to offer the model, or null for a request that offers none.
   *
   * Read once per step, so a registry change between steps reaches the next
   * request — and is visible in the log, because a changed schema produces a new
   * `request/tools` row that the next `request/header` cites.
   */
  schemas(): readonly ToolSchema[] | null;
  /**
   * Whether this call may overlap with others. Re-read as a group is filled, so
   * a guard that turns a tool exclusive takes effect on the calls not yet
   * started rather than only on the next step.
   */
  executionMode(request: ToolCallRequest): "parallel" | "exclusive";
  execute(request: ToolCallRequest): Promise<ToolCallOutcome>;
  /** Pipeline-backed seams: the intent an approval for this call must bind, or null outside the authorized classes. */
  authorizationIntent?(request: ToolCallRequest): AuthorizationIntentResult | null;
  /**
   * Pipeline-backed seams: why the automatic checks (guards, hooks) would refuse this call, asked before a person is
   * (UX-03); null to ask. A gate that skips the question still runs the call through `execute`, where they decide again.
   * HP-28: `gated: false` is for a call no question covers, asked only when PermissionRequest hooks exist; "ask" means a
   * hook wants a person asked.
   */
  denialBeforeApproval?(request: ToolCallRequest, gated?: boolean): Promise<ToolDenial | "ask" | null>;
  /** Pipeline-backed seams: a composed approval gate binds itself, so sub-calls are asked and approvals required. */
  bindApprovalGate?(gate: BoundApprovalGate): void;
  /** Pipeline-backed seams: why a person says yes to every call of this tool first, whatever the gate narrows (the organisation floor or the agent's own rules), or null. */
  needsPerson?(toolName: string): string | null;
  /** Pipeline-backed seams: the signed rule that lets this call run without a question of the bound gate, or null. */
  signedRule?(request: ToolCallRequest): string | null;
  /** The signed action class of a visible tool, or null when the seam cannot name it (an approval mode then gates it). */
  actionClassOf?(toolName: string, rawArguments?: string): ActionClass | null;
  /** Approval-gated seams: whether a call of this tool would be put to a person before it runs (HP-05 file restore never asks). */
  asksBeforeRunning?(toolName: string): boolean;
  /**
   * HP-14, pipeline-backed seams: the call's arguments with schema drift undone, or null to send them as they came. The
   * loop asks once, before anything else sees the call, so approval, guards and the body all read the same bytes.
   */
  coerceArguments?(request: ToolCallRequest): { readonly rawArguments: string; readonly coercions: readonly ArgumentCoercion[] }
    | { readonly refusal: string } | null;
}

/**
 * Close in this process what a skill closed earlier in the same conversation, before its next request. Tools that are
 * offered here and cannot be closed stop the chat: it never goes on with more than the skill left it.
 */
export function keepToolsClosed(tools: AgentToolSeam | undefined, closed: readonly string[]): void {
  if (tools === undefined || closed.length === 0) return;
  if (closed.includes("amc:web-only") && tools !== EMPTY_TOOL_SEAM) throw new Error("This chat has read the web. Open a new chat for work in a folder.");
  if (tools.withhold !== undefined) return tools.withhold(closed);
  if (tools.schemas()?.some(tool => closed.includes(tool.name)) === true) throw new Error("AMC cannot close here what a skill closed earlier in this chat. Start a new chat.");
}

/**
 * The seam a composition uses when no tool registry is mounted.
 *
 * A real object with an empty catalogue, deliberately, rather than an optional
 * dependency: "tools absent" and "tools broken" must not look the same from the
 * outside. It offers the model nothing, so a well-behaved model asks for
 * nothing; a model that invents a call anyway gets an honest ERROR result rather
 * than a dangling call the log cannot close.
 */
export const EMPTY_TOOL_SEAM: AgentToolSeam = Object.freeze({
  schemas: (): readonly ToolSchema[] | null => null,
  executionMode: (): "parallel" | "exclusive" => "parallel",
  execute: (request: ToolCallRequest): Promise<ToolCallOutcome> =>
    Promise.resolve({
      outcome: "ERROR",
      content: `[amc:loop] no tool registry is mounted, so "${request.toolName}" cannot be executed.`,
      exitCode: null,
      timedOut: false,
      denied: false
    })
});
