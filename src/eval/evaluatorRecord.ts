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
import { selectedInputs, type SuiteInputs } from "./suiteLoader.js";
import { appendSealedEvalAudit, sealedSessionIds } from "./evalAudit.js";
import type { AttemptAnswer, AttemptInputs } from "./attemptFacts.js";
import type { AttemptClaim } from "./completionClaim.js";
import type { CriterionVerdict } from "./evaluator.js";
import { EVALUATOR_VERSION, evaluatorDigest } from "./evaluatorIdentity.js";
import type { RunTiming } from "./runTiming.js";

const EVAL_EVALUATION_AUDIT = "EVAL_EVALUATION";
const EVAL_VERDICT_AUDIT = "EVAL_VERDICT";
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
  /** HL-12: whether the final text claims done, joined with the verdict (src/eval/completionClaim.ts). */
  readonly claim: AttemptClaim;
  /** HL-47 (a), absent in records written before it (src/eval/attemptFacts.ts). */
  readonly answer?: AttemptAnswer;
  readonly inputs?: AttemptInputs | null;
  readonly turnStarted?: boolean;
  readonly failureCode?: string | null;
  /** HL-14b: on a task with a pushback, the first turn's answer (src/eval/attemptFacts.ts pushbackAnswers). */
  readonly firstAnswer?: AttemptAnswer | null;
}

export interface EvaluatorSection {
  readonly version: string;
  readonly digest: string;
  readonly sessionId: string;
  readonly verdictsSha256: string;
  readonly harnessDigests: readonly string[];
}

/**
 * The eval runner gives each attempt its own folder in the system prompt, so the prompt and composition differ per
 * attempt. The variant digest replaces the realized prompt with the digest of its template (the persona with the folder
 * as a placeholder) and sets the composition aside, so two personas give two variant digests and two attempts of one
 * persona give one. The full harness digest is kept beside it.
 */
function variantDigestOf(record: HarnessRecord, inputsSha256: string): string {
  return sha256Hex(canonicalize({ ...record, run: record.run === null ? null : { ...record.run, systemPrompt: `template:${inputsSha256}`, composition: `inputs:${inputsSha256}` } }));
}

/**
 * `inputsSha256` is the digest of what the runner composed the attempt from, apart from its folder: the persona template
 * and the effective settings (provider, model, tools, step limit, allowed action classes). The realized prompt and the
 * composition digest are replaced by it, so settings the harness record does not hold (the step limit) still count.
 */
export function attemptHarness(rows: readonly EvidenceEvent[], inputsSha256: string): { harnessDigest: string | null; variantDigest: string | null } {
  const harness = harnessRowsOf(rows);
  const only = harness.length === 1 && harness[0]!.problem === null ? harness[0]! : null;
  return { harnessDigest: only?.harnessDigest ?? null, variantDigest: only?.record ? variantDigestOf(only.record, inputsSha256) : null };
}

/** Over the JSON form, so the digest made at write time equals the one recomputed from the parsed row or file. */
export const verdictsDigest = (evaluations: readonly unknown[]): string => sha256Hex(canonicalize(JSON.parse(JSON.stringify(evaluations)) as unknown));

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

interface ResultsView extends SuiteInputs {
  readonly runId?: unknown;
  readonly evaluator?: EvaluatorSection;
  readonly tasks?: ReadonlyArray<{ readonly taskId: string; readonly attempts: ReadonlyArray<Record<string, unknown>> }>;
}

export interface EvaluationCheck { readonly ok: boolean; readonly legacy: boolean; readonly problems: readonly string[] }

type Audit = { readonly row: EvidenceEvent; readonly meta: Record<string, unknown> };

function verdictProblems(results: ResultsView, own: readonly Audit[]): string[] {
  const section = results.evaluator!;
  const problems: string[] = [];
  const header = own.find(({ meta }) => meta.auditType === EVAL_EVALUATION_AUDIT)?.meta;
  const signed = own.filter(({ meta }) => meta.auditType === EVAL_VERDICT_AUDIT).map(({ meta }) => meta.evaluation as AttemptEvaluation);
  if (header === undefined || header.runId !== results.runId) problems.push("evaluator-session-missing");
  if (verdictsDigest(signed) !== section.verdictsSha256 || header?.verdictsSha256 !== section.verdictsSha256) problems.push("verdicts-digest-mismatch");
  if (header !== undefined && header.evaluatorDigest !== section.digest) problems.push("evaluator-digest-mismatch");
  const byAttempt = new Map(signed.map((evaluation) => [`${evaluation.taskId}#${evaluation.attempt}`, evaluation]));
  for (const task of results.tasks ?? []) for (const attempt of task.attempts) {
    const row = byAttempt.get(`${task.taskId}#${String(attempt.attempt)}`);
    const pick = (value: Record<string, unknown> | AttemptEvaluation | undefined) => value === undefined ? null
      : canonicalize({ verdict: value.verdict, criteria: value.criteria, timing: value.timing, harnessDigest: value.harnessDigest, claim: value.claim,
        answer: value.answer, inputs: value.inputs, turnStarted: value.turnStarted, failureCode: value.failureCode, ...(value.firstAnswer === undefined ? {} : { firstAnswer: value.firstAnswer }) });
    if (row === undefined || pick(row) !== pick(attempt)) problems.push(`verdict-mismatch:${task.taskId}#${String(attempt.attempt)}`);
  }
  return problems;
}

/**
 * Whether a results file and its verdicts are exactly what the signed rows say. It always reads the verified ledger
 * itself (no caller-supplied rows), binds the results digest to the run's own sealed bookkeeping session
 * `eval-suite-<runId>`, and requires the evaluator session to be sealed too.
 */
export function verifyEvaluatedResults(workspace: string, resultsJson: string): EvaluationCheck {
  const rows = readBudgetEvents(workspace);
  const sealed = sealedSessionIds(workspace);
  const results = JSON.parse(resultsJson) as ResultsView;
  const audits: Audit[] = rows.filter((row) => row.event_type === "audit").map((row) => ({ row, meta: budgetMeta(row) }));
  const problems: string[] = [];
  const runSession = `eval-suite-${String(results.runId)}`;
  const recorded = audits.find(({ row, meta }) => row.session_id === runSession && meta.auditType === "EVAL_SUITE_RUN" && meta.resultsSha256 === sha256Hex(resultsJson));
  if (recorded === undefined) problems.push("results-not-recorded");
  else if (!sealed.has(runSession)) problems.push("run-session-not-sealed");
  if (recorded?.meta.inputsSha256 !== undefined && (!results.tasks || !results.fixtures || !results.graderFixtures ||
      recorded.meta.inputsSha256 !== sha256Hex(canonicalize(selectedInputs(results, results.tasks.map(task => task.taskId))))))
    problems.push("suite-inputs-mismatch");
  if (results.evaluator === undefined) return { ok: problems.length === 0, legacy: true, problems };
  const section = results.evaluator;
  if (!section.sessionId.startsWith(SESSION_PREFIX) || !sealed.has(section.sessionId)) problems.push("evaluator-session-not-sealed");
  problems.push(...verdictProblems(results, audits.filter(({ row }) => row.session_id === section.sessionId)));
  return { ok: problems.length === 0, legacy: false, problems };
}
