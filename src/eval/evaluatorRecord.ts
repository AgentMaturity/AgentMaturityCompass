/**
 * HP-36: the evaluator's own run as evidence, and reading it back.
 *
 * One sealed bookkeeping session `eval-evaluator-<runId>` per suite run: an `EVAL_EVALUATION` row (run id, suite digest,
 * evaluator version and digest, the harness digests it graded, the digest of its verdicts) and one `EVAL_VERDICT` row
 * per attempt (agent session id, harness digests, verdict, per-criterion verdicts, timing). The results file names the
 * session and the verdict digest, and `EVAL_SUITE_RUN` still signs the file's digest.
 *
 * `verifyEvaluatedResults` refuses an edited results file or verdict: the results digest must be a recorded
 * `EVAL_SUITE_RUN`, the verdict rows must hash to the digest both the header row and the file state, and every
 * attempt's criteria, verdict and timing in the file must equal its signed row. A results file from before HP-36 has no
 * evaluator section; it still reads, and verifies by its digest alone (`legacy: true`).
 */
import { budgetMeta, readBudgetEvents } from "../budgets/nativeBudgetUsage.js";
import { harnessRowsOf } from "../harness/harnessRows.js";
import type { HarnessRecord } from "../harness/harnessRecord.js";
import type { EvidenceEvent } from "../types.js";
import { sha256Hex } from "../utils/hash.js";
import { canonicalize } from "../utils/json.js";
import { appendSealedEvalAudit } from "./evalAudit.js";
import { EVALUATOR_VERSION, evaluatorDigest, type CriterionVerdict } from "./evaluator.js";
import type { RunTiming } from "./runTiming.js";

export const EVAL_EVALUATION_AUDIT = "EVAL_EVALUATION";
export const EVAL_VERDICT_AUDIT = "EVAL_VERDICT";
const SESSION_PREFIX = "eval-evaluator-";

export interface AttemptEvaluation {
  readonly taskId: string;
  readonly attempt: number;
  readonly agentSessionId: string | null;
  /** The attempt session's harness digest (HP-35), recomputed from its record; null when absent, unreadable or changed mid-session. */
  readonly harnessDigest: string | null;
  /** The same record with the per-attempt system prompt and composition masked: equal for attempts of one variant. */
  readonly variantDigest: string | null;
  readonly verdict: "pass" | "fail" | "error";
  readonly criteria: readonly CriterionVerdict[];
  readonly timing: RunTiming;
}

export interface EvaluatorSection {
  readonly version: string;
  readonly digest: string;
  readonly sessionId: string;
  readonly verdictsSha256: string;
  readonly harnessDigests: readonly string[];
}

/** The eval runner gives each attempt its own directory in the system prompt, so the prompt and composition differ per attempt. */
function variantDigestOf(record: HarnessRecord): string {
  return sha256Hex(canonicalize({ ...record, run: record.run === null ? null : { ...record.run, systemPrompt: "per-attempt", composition: "per-attempt" } }));
}

export function attemptHarness(rows: readonly EvidenceEvent[]): { harnessDigest: string | null; variantDigest: string | null } {
  const harness = harnessRowsOf(rows);
  const only = harness.length === 1 && harness[0]!.problem === null ? harness[0]! : null;
  return { harnessDigest: only?.harnessDigest ?? null, variantDigest: only?.record ? variantDigestOf(only.record) : null };
}

/** Over the JSON form, so the digest made at write time equals the one recomputed from the parsed row or file. */
export const verdictsDigest = (evaluations: readonly AttemptEvaluation[]): string => sha256Hex(canonicalize(JSON.parse(JSON.stringify(evaluations)) as unknown));

/** Writes the evaluator session; returns the section the results file carries. */
export function recordEvaluation(workspace: string, runId: string, suiteSha256: string, evaluations: readonly AttemptEvaluation[]): EvaluatorSection {
  const harnessDigests = [...new Set(evaluations.map((evaluation) => evaluation.harnessDigest).filter((digest): digest is string => digest !== null))].sort();
  const section = { version: EVALUATOR_VERSION, digest: evaluatorDigest(), sessionId: `${SESSION_PREFIX}${runId}`, verdictsSha256: verdictsDigest(evaluations), harnessDigests };
  appendSealedEvalAudit(workspace, section.sessionId, suiteSha256,
    { trustTier: "OBSERVED", auditType: EVAL_EVALUATION_AUDIT, runId, suiteSha256, evaluatorVersion: section.version, evaluatorDigest: section.digest,
      harnessDigests, attempts: evaluations.length, verdictsSha256: section.verdictsSha256 },
    evaluations.map((evaluation) => ({ trustTier: "OBSERVED", auditType: EVAL_VERDICT_AUDIT, runId, evaluation })));
  return section;
}

interface ResultsView {
  readonly runId?: unknown;
  readonly evaluator?: EvaluatorSection;
  readonly tasks?: ReadonlyArray<{ readonly taskId: string; readonly attempts: ReadonlyArray<Record<string, unknown>> }>;
}

export interface EvaluationCheck { readonly ok: boolean; readonly legacy: boolean; readonly problems: readonly string[] }

/** Whether a results file and its verdicts are exactly what the signed rows say. */
export function verifyEvaluatedResults(workspace: string, resultsJson: string, rows: readonly EvidenceEvent[] = readBudgetEvents(workspace)): EvaluationCheck {
  const digest = sha256Hex(resultsJson);
  const audits = rows.filter((row) => row.event_type === "audit").map((row) => ({ row, meta: budgetMeta(row) }));
  const problems: string[] = [];
  if (!audits.some(({ meta }) => meta.auditType === "EVAL_SUITE_RUN" && meta.resultsSha256 === digest)) problems.push("results-not-recorded");
  const results = JSON.parse(resultsJson) as ResultsView;
  if (results.evaluator === undefined) return { ok: problems.length === 0, legacy: true, problems };
  const section = results.evaluator;
  const own = audits.filter(({ row }) => row.session_id === section.sessionId && row.session_id.startsWith(SESSION_PREFIX));
  const header = own.find(({ meta }) => meta.auditType === EVAL_EVALUATION_AUDIT)?.meta;
  const signed = own.filter(({ meta }) => meta.auditType === EVAL_VERDICT_AUDIT).map(({ meta }) => meta.evaluation as AttemptEvaluation);
  if (header === undefined || header.runId !== results.runId) problems.push("evaluator-session-missing");
  if (verdictsDigest(signed) !== section.verdictsSha256 || header?.verdictsSha256 !== section.verdictsSha256) problems.push("verdicts-digest-mismatch");
  if (header !== undefined && header.evaluatorDigest !== section.digest) problems.push("evaluator-digest-mismatch");
  const byAttempt = new Map(signed.map((evaluation) => [`${evaluation.taskId}#${evaluation.attempt}`, evaluation]));
  for (const task of results.tasks ?? []) for (const attempt of task.attempts) {
    const row = byAttempt.get(`${task.taskId}#${String(attempt.attempt)}`);
    const pick = (value: Record<string, unknown> | AttemptEvaluation | undefined) => value === undefined ? null
      : canonicalize({ verdict: value.verdict, criteria: value.criteria, timing: value.timing, harnessDigest: value.harnessDigest });
    if (row === undefined || pick(row) !== pick(attempt)) problems.push(`verdict-mismatch:${task.taskId}#${String(attempt.attempt)}`);
  }
  return { ok: problems.length === 0, legacy: false, problems };
}
