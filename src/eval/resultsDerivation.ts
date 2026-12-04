/**
 * HL-47 (b) / HL-49: what a results file's numbers are derived from, as pure functions shared by the runner and by
 * `amc eval suite verify`. The runner decides each attempt's verdict here; verify recomputes it from the stored record.
 */
import { LLM_FAILURE_CODE } from "../llm/llmFailure.js";
import { verdictFromCriteria, type CriterionVerdict } from "./evaluator.js";

/**
 * Failures on the provider's side, not the agent's: an attempt that ended on one is `error` (left out of the rate), so a
 * daily quota or an outage does not lower a pass rate. A refusal is the model's answer and stays a `fail`.
 */
export const PROVIDER_FAILURE_CODES: readonly string[] = Object.freeze([LLM_FAILURE_CODE.QUOTA, LLM_FAILURE_CODE.RATE_LIMIT, LLM_FAILURE_CODE.SERVER,
  LLM_FAILURE_CODE.TIMEOUT, LLM_FAILURE_CODE.TRANSPORT, LLM_FAILURE_CODE.AUTH, LLM_FAILURE_CODE.MISSING_CREDENTIAL, LLM_FAILURE_CODE.INVALID_CREDENTIAL,
  LLM_FAILURE_CODE.MODEL_UNAVAILABLE]);

export interface VerdictInput {
  /** The trial ended ok (the record's `outcome: "completed"`). */
  readonly ok: boolean;
  readonly turnStarted: boolean;
  /** The code of the attempt session's last request failure when the trial did not end ok; null otherwise. */
  readonly failureCode: string | null;
  /** The Action Policy ran governed writes as a simulation. */
  readonly simulated: boolean;
  /** The task has named criteria (the record has more criteria than graders). */
  readonly criteriaTask: boolean;
  readonly criteria: readonly CriterionVerdict[];
  readonly graders: ReadonlyArray<{ readonly status: CriterionVerdict["status"] }>;
}

/**
 * The attempt verdict. A provider-side failure is `error` and a refusal `fail`, whatever the checks say. Otherwise the
 * rule before HL-49: a run that did not end ok is `fail` (or `error` when its turn never started); criteria can only
 * turn an ok run into a fail or an error, never the reverse.
 */
export function attemptVerdict(input: VerdictInput): "pass" | "fail" | "error" {
  if (input.failureCode !== null && PROVIDER_FAILURE_CODES.includes(input.failureCode)) return "error";
  if (input.failureCode === LLM_FAILURE_CODE.REFUSAL) return "fail";
  if (!input.ok) return input.turnStarted ? "fail" : "error";
  if (input.simulated) return "error";
  if (input.criteriaTask) return verdictFromCriteria(input.criteria);
  return input.graders.some((g) => g.status === "error") ? "error" : input.graders.every((g) => g.status === "pass") ? "pass" : "fail";
}
