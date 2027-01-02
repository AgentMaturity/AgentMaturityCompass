import type { ExecutionStatus } from "../execution/executionContract.js";
import type { NativeValidationResult } from "./nativeValidation.js";
import type { TurnCheckRow } from "./turnVerification.js";

export const completionStatuses = ["checks-passed", "not-verified", "not-checkable"] as const;
export const completionReasons = [
  "selected-checks", "workspace-checks", "no-checks", "turn-incomplete", "effects-unsettled", "missing-record",
  "checks-unavailable", "checks-failed", "checks-modified", "checks-outdated", "multiple-turns", "editable-check", "day-limit"
] as const;
export interface TaskCompletion {
  readonly status: typeof completionStatuses[number];
  readonly reason: typeof completionReasons[number];
  readonly turn: number | null;
}

interface CompletionInput {
  readonly turn: number | null;
  readonly check: TurnCheckRow | undefined;
  readonly validation: NativeValidationResult;
  readonly requested: boolean;
  readonly execution: ExecutionStatus | null;
  readonly interrupted?: boolean;
  readonly aggregate?: boolean;
}

/** An ambiguous last turn cannot supply a passing check, even before full evidence verification. */
export function finalTurnCheck(checks: readonly TurnCheckRow[] | undefined): TurnCheckRow | undefined {
  if (!checks) return undefined;
  const last = checks.at(-1);
  return last && checks.findIndex(row => row.turn === last.turn) === checks.length - 1 ? last : undefined;
}

/** Report exactly the scope of the last root turn's checks. Model prose is never a pass condition.
 * Execution, the signature and task acceptance answer different questions. This report issues no new evidence. */
export function taskCompletion({ turn, check, validation, requested, execution, interrupted, aggregate }: CompletionInput): TaskCompletion {
  const unverified = (reason: TaskCompletion["reason"]): TaskCompletion => ({ status: "not-verified", reason, turn });
  if (aggregate) return { status: "not-checkable", reason: "multiple-turns", turn: null };
  if (interrupted || !execution || execution.phases.admission !== "succeeded" || execution.phases["model-completion"] !== "succeeded") {
    return unverified("turn-incomplete");
  }
  if (validation.turn === turn && validation.checks.some(item => item.reason === "day-limit")) return unverified("day-limit");
  if (execution.phases["side-effect-completion"] !== "succeeded" || execution.recheckFailures.length) return unverified("effects-unsettled");
  if (turn === null || !check || check.turn !== turn || execution.phases["evidence-verification"] === "failed") return unverified("missing-record");
  if (check.verificationChanged) return unverified("checks-modified");
  if (check.verifyOnStop === "config-unverified") return unverified("checks-unavailable");
  if (check.status === "changed-and-checked-fail" || validation.status === "failed") return unverified("checks-failed");
  if (check.status === "changed-unchecked" && (check.reason !== "no-check" || requested)) return unverified("checks-outdated");
  const workspace = !requested && check.verifyOnStop === "on" && check.status === "changed-and-checked-pass";
  if (requested || workspace || check.verifyOnStop === "validate" || validation.status !== "not-requested") {
    const passed = (workspace || check.verifyOnStop === "validate") && validation.status === "passed" && validation.turn === turn &&
      validation.configSha256 !== null && validation.checks.length > 0 &&
      validation.checks.every(c => c.status === "passed" && c.exitCode === 0 && !c.timedOut && c.outputEventId !== null);
    if (!passed) return unverified("checks-unavailable");
    if (!validation.checks.every(item => item.outputEventId && check.matchedFiles?.includes(item.outputEventId))) return unverified("editable-check");
    if (check.status !== "no-changes" && (check.status !== "changed-and-checked-pass" || !check.checkEventId)) return unverified("checks-outdated");
    return { status: "checks-passed", reason: workspace ? "workspace-checks" : "selected-checks", turn };
  }
  if (check.status !== "no-changes" && check.verifyOnStop !== "no-checks") return unverified("checks-unavailable");
  return { status: "not-checkable", reason: "no-checks", turn };
}

export function describeCompletion(value: TaskCompletion): string {
  if (value.status === "checks-passed") {
    const scope = value.reason === "workspace-checks" ? "workspace checks after the last change" : "selected checks for this turn";
    return `Checks passed for the ${scope}. Review the answer before relying on it.`;
  }
  if (value.reason === "multiple-turns") return "No check available for the whole run. Review each child and its checks.";
  if (value.reason === "day-limit") return "Not verified. This workspace reached its limit for today, so the check did not run.";
  if (value.reason === "editable-check") return "Not verified. A command passed, but it can depend on files the agent could change.";
  if (value.status === "not-checkable") return "No check available. Choose how to test the result before the next run.";
  return "Not verified. Review the task record, actions and checks before using the answer.";
}
