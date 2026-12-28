import type { NativeValidationCheckResult, NativeValidationStatus } from "../agent/nativeValidation.js";
import { parseNativeValidationResult } from "../agent/nativeValidationResult.js";
import type { TurnEndReason } from "../session/sessionTypes.js";
import { turnCheckFrom, type TurnCheckRow } from "../agent/turnVerification.js";
import { TERMINAL_STATES } from "../actions/receiptStates.js";
import { parseExecutionStatus, type ExecutionStatus } from "../execution/executionContract.js";

/** Only the fields chat actually displays, not a fabricated full run summary. */
export interface NativeChatChildSummary {
  readonly sessionId: string;
  readonly driverStatus: "idle" | "failed";
  readonly assistantText: readonly string[];
  readonly endings: readonly { readonly reason: TurnEndReason; readonly turn?: number }[];
  readonly validation?: { readonly status: NativeValidationStatus; readonly turn?: number; readonly checks?: readonly NativeValidationCheckResult[] };
  /** How far the answer and its actions came. Absent when AMC cannot read it. */
  readonly execution?: ExecutionStatus;
  readonly usage?: unknown;
  readonly diagnostics?: unknown;
  /** HP-04: the child's turn check rows, re-admitted field by field. */
  readonly turnChecks?: readonly TurnCheckRow[];
  /** Not every action of this chat was done, and the signed receipts say of each how it ended: done, refused, or stopped before it began. */
  readonly everyEndKnown?: true;
}
export type NativeChatResult =
  | { readonly ok: true; readonly summary: NativeChatChildSummary }
  | { readonly ok: false; readonly code: "OUTPUT_TRUNCATED" | "RESULT_INVALID" | "RESULT_STATE_INVALID" | "SESSION_MISMATCH" | "FORK_IDENTITY_INVALID" | "RESULT_HISTORY_CHANGED" | "RESULT_UNSIGNED" | "VAULT_LOCKED"; readonly message: string };

const ENDINGS: ReadonlySet<string> = new Set<TurnEndReason>(["complete", "cancelled", "error", "interrupted", "max_steps", "max_tokens", "blocked"]);
const VALIDATION: ReadonlySet<string> = new Set<NativeValidationStatus>(["not-requested", "pending", "passed", "failed", "unavailable"]);
function object(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

/** "effects-unsettled" is an answer that came to its end by itself. A receipt that is open, unknown or not readable leaves the end unknown. */
function everyEndKnown(row: Record<string, unknown>): boolean {
  const states = object(row.completion)?.reason === "effects-unsettled" ? parseExecutionStatus(row.execution)?.receiptStates ?? [] : [];
  return states.length > 0 && states.every(state => (TERMINAL_STATES as ReadonlySet<string>).has(state));
}

/**
 * Check the closed child's protocol before changing chat's known session.
 * This is not signature verification, writer acquisition or recovery. A valid
 * failed/cancelled summary remains such; exit code is handled separately.
 */
export function parseNativeChatResult(input: {
  readonly stdout: string;
  readonly truncated: boolean;
  readonly requestedSessionId: string | null;
  readonly forkFrom: string | null;
  /** Last admitted cumulative summary in this chat, never a guessed disk cursor. */
  readonly previousSummary?: NativeChatChildSummary | null;
  /** The child wrote the vault's locked refusal (VAULT_LOCKED_PREFIX) to stderr. */
  readonly childVaultLocked?: boolean;
}): NativeChatResult {
  if (input.truncated) return { ok: false, code: "OUTPUT_TRUNCATED", message: "The child output exceeded the display limit. Its partial summary cannot establish a session reference." };
  const invalid = (): NativeChatResult => input.childVaultLocked === true
    ? { ok: false, code: "VAULT_LOCKED", message: "The vault is locked, so the turn could not be signed. Run chat from your own terminal "
      + "(it uses the passphrase `amc setup` or `amc up` remembered, or asks for it), or export AMC_VAULT_PASSPHRASE for this shell." }
    : { ok: false, code: "RESULT_INVALID", message: "AMC got no summary of this answer that it can read, so it cannot tell how the answer ended." };
  let row: Record<string, unknown> | null;
  try { row = object(JSON.parse(input.stdout)); } catch { return invalid(); }
  if (!row || typeof row.sessionId !== "string" || !row.sessionId.trim() || row.sessionId.trim() !== row.sessionId
      || /[\x00-\x1f\x7f-\x9f]/.test(row.sessionId) || !Array.isArray(row.assistantText)
      || !row.assistantText.every(block => typeof block === "string")) return invalid();
  if (row.driverStatus !== "idle" && row.driverStatus !== "failed") return {
    ok: false, code: "RESULT_STATE_INVALID", message: "The closed child did not return a supported terminal driver state. No running or unknown state is treated as a completed command."
  };
  if (row.unsignedRows !== undefined) {
    if (typeof row.unsignedRows !== "number" || !Number.isSafeInteger(row.unsignedRows) || row.unsignedRows < 0) return invalid();
    if (row.unsignedRows > 0) return { ok: false, code: "RESULT_UNSIGNED", message: "The child reports unsigned session rows. Chat will not present their text as a signed recorded reply; inspect the session evidence before continuing." };
  }
  if (input.forkFrom !== null) {
    if (row.sessionId === input.forkFrom || (input.requestedSessionId !== null && row.sessionId === input.requestedSessionId)) return {
      ok: false, code: "FORK_IDENTITY_INVALID", message: "The fork result names an existing parent/current session rather than a distinct child. The queued fork was not accepted."
    };
  } else if (input.requestedSessionId !== null && row.sessionId !== input.requestedSessionId) return {
    ok: false, code: "SESSION_MISMATCH", message: "The resumed child result does not match the explicitly requested session. Chat will not switch to the returned identity."
  };
  const endings: { reason: TurnEndReason; turn?: number }[] = [];
  if (row.endings !== undefined) {
    if (!Array.isArray(row.endings)) return invalid();
    for (const item of row.endings) {
      const ending = object(item);
      if (!ending || typeof ending.reason !== "string" || !ENDINGS.has(ending.reason)) return invalid();
      if (ending.turn !== undefined && (typeof ending.turn !== "number" || !Number.isSafeInteger(ending.turn) || ending.turn < 1)) return invalid();
      endings.push({ reason: ending.reason as TurnEndReason, ...(ending.turn === undefined ? {} : { turn: ending.turn as number }) });
    }
  }
  let validation: NativeChatChildSummary["validation"];
  if (row.validation !== undefined) {
    const value = object(row.validation);
    if (!value || typeof value.status !== "string" || !VALIDATION.has(value.status)) return invalid();
    const whole = parseNativeValidationResult(value);
    validation = { status: value.status as NativeValidationStatus, ...(whole === null || whole.turn === null ? {} : { turn: whole.turn, checks: whole.checks }) };
  }
  const assistantText = row.assistantText as string[], execution = parseExecutionStatus(row.execution);
  const previous = input.previousSummary;
  if (input.forkFrom === null && previous?.sessionId === row.sessionId
      && (assistantText.length < previous.assistantText.length
        || previous.assistantText.some((text, index) => assistantText[index] !== text)
        || endings.length < previous.endings.length
        || previous.endings.some((ending, index) => endings[index]?.reason !== ending.reason
          || (ending.turn !== undefined && endings[index]?.turn !== ending.turn)))) {
    return { ok: false, code: "RESULT_HISTORY_CHANGED", message: "The resumed summary no longer extends the history already displayed. Chat will not skip, relabel or replace earlier replies; inspect the session before continuing." };
  }
  return { ok: true, summary: {
    sessionId: row.sessionId, driverStatus: row.driverStatus,
    assistantText: [...assistantText], endings,
    ...(validation === undefined ? {} : { validation }),
    ...(execution === null ? {} : { execution }),
    ...(row.usage === undefined ? {} : { usage: row.usage }),
    ...(row.diagnostics === undefined ? {} : { diagnostics: row.diagnostics }),
    ...(Array.isArray(row.turnChecks) ? { turnChecks: row.turnChecks.flatMap(item => { const parsed = turnCheckFrom(item, object(item)?.eventId); return parsed === null ? [] : [parsed]; }) } : {}),
    ...(everyEndKnown(row) ? { everyEndKnown: true as const } : {})
  } };
}
