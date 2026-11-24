/**
 * HP-36: the evaluator pass. It runs after an attempt's session is sealed and reads only (a) the attempt's verified
 * session rows, (b) the attempt directory's end state, (c) the suite and grader files snapshotted before the first
 * attempt, and (d) signed judge calibration rows. It never reads a claim of success: a sentence in the transcript is at
 * most the input to a text check the suite author chose.
 *
 * Every criterion gets `pass | fail | error | not-run`, a fixed reason code and an evidence reference. A criterion
 * passes only when all its gating checks pass; a failing check beats an erroring one; an uncalibrated judge check is
 * `not-run` and never gates. A criterion graded only by judges is advisory: reported, never gating, never scored.
 * An attempt with criteria passes only when every required criterion passes. Any exception in a check is `error`.
 */
import type { HttpTransport } from "../llm/adapter/transport.js";
import type { TrialProviderSelection } from "../experiments/nativeTrialRunner.js";
import { sha256Hex } from "../utils/hash.js";
import { canonicalize } from "../utils/json.js";
import { checkResult, evidenceCheck, fileCheck, jsonCheck, type AttemptEvidence, type CheckResult, type CheckStatus } from "./evaluatorChecks.js";
import { runJudge } from "./judgeGrader.js";
import { findCalibration, judgeKey, type CalibrationLookup } from "./suiteJudgeCalibration.js";
import { gradeCommand, gradeText, type GraderResult } from "./suiteGraders.js";
import type { LoadedSuite } from "./suiteLoader.js";
import type { EvalCheck, EvalJudgeCheck, EvalTask } from "./suiteSchema.js";


export interface CriterionVerdict {
  readonly id: string;
  readonly required: boolean;
  readonly advisory: boolean;
  readonly status: CheckStatus;
  readonly reason: string;
  readonly detail: string;
  readonly ref: string | null;
  readonly calibrationSha256: string | null;
  readonly checks: readonly CheckResult[];
}

export interface EvaluationContext {
  readonly workspace: string;
  readonly loaded: LoadedSuite;
  readonly task: EvalTask;
  readonly evidence: AttemptEvidence;
  readonly provider: TrialProviderSelection;
  readonly allowUnconfined: boolean;
  readonly label: string;
  /** What each judge key's calibration was when the run used it (re-read before every judge call; a change marks it changed). */
  readonly calibrations: Map<string, CalibrationLookup>;
  readonly stubJudgeTransport?: HttpTransport;
}

function fromGrader(grader: GraderResult, evidence: AttemptEvidence): CheckResult {
  const reason = grader.reason ?? (grader.status === "pass" ? "ok" : grader.status === "fail" ? (grader.exitCode !== undefined ? "exit-status" : "mismatch")
    : grader.detail.startsWith("timed out") ? "timeout" : "check-error");
  // Every verdict names its evidence: the reply's row for text graders, the staged outputs for a command that ran.
  const ref = grader.outputsSha256 !== undefined ? `staged:sha256:${grader.outputsSha256}`
    : TEXT_GRADERS.has(grader.type) ? evidence.finalTextRef ?? sessionRef(evidence) : sessionRef(evidence);
  return { ...checkResult(grader.type, grader.status, reason, grader.detail, ref),
    ...(grader.confined === undefined ? {} : { confined: grader.confined, backend: grader.backend, exitCode: grader.exitCode ?? null }) };
}

const TEXT_GRADERS = new Set(["exact", "contains", "not_contains", "regex"]);
const sessionRef = (evidence: AttemptEvidence): string | null => evidence.sessionId === null ? null : `session:${evidence.sessionId}`;

async function judgeCheck(check: EvalJudgeCheck, ctx: EvaluationContext): Promise<CheckResult> {
  const labels = ctx.loaded.labelSets.get(check.labels);
  if (labels === undefined) return checkResult("llm_judge", "error", "labels-missing", `the labelled set ${check.labels} was not loaded with the suite`);
  // The loader's digest is a claim like any stored one: recomputed from the snapshot bytes before it is trusted.
  const snapshot = { ...labels, sha256: sha256Hex(labels.bytes) };
  const key = judgeKey(ctx.provider, check, snapshot.sha256);
  const cacheKey = canonicalize(key);
  // HP-36 second review: re-read before every judge call, so a calibration superseded during the run (a newer failure or
  // a pending reassessment) is never used. The map remembers what the run relied on; a change mid-run is recorded as such.
  const found = findCalibration(ctx.workspace, key, snapshot);
  const before = ctx.calibrations.get(cacheKey);
  const changed = before !== undefined && (before.status !== found.status || (before.status === "calibrated" && found.status === "calibrated" && before.recordSha256 !== found.recordSha256));
  ctx.calibrations.set(cacheKey, changed ? { status: "uncalibrated", detail: "the calibration changed during this run" } : found);
  if (found.status !== "calibrated") return { ...checkResult("llm_judge", "not-run", "judge-uncalibrated", found.detail, sessionRef(ctx.evidence)), calibrationSha256: null };
  if (ctx.evidence.finalText === null) return { ...checkResult("llm_judge", "error", "unreadable", "no final assistant text to judge", sessionRef(ctx.evidence)), calibrationSha256: found.recordSha256 };
  const judged = await runJudge({ workspace: ctx.workspace, provider: ctx.provider, rubric: check.rubric, answer: ctx.evidence.finalText, label: ctx.label,
    ...(ctx.stubJudgeTransport === undefined ? {} : { stubTransport: ctx.stubJudgeTransport }) });
  return { ...checkResult("llm_judge", judged.verdict ?? "error", judged.reason, judged.detail, judged.sessionId === null ? null : `session:${judged.sessionId}`),
    calibrationSha256: found.recordSha256 };
}

async function runCheck(check: EvalCheck, ctx: EvaluationContext): Promise<CheckResult> {
  try {
    switch (check.type) {
      case "file": return fileCheck(check, ctx.evidence);
      case "evidence": return evidenceCheck(check, ctx.evidence);
      case "json": return jsonCheck(check, ctx.evidence);
      case "llm_judge": return await judgeCheck(check, ctx);
      case "script": case "tests": return fromGrader(await gradeCommand(check, { fixture: ctx.loaded.fixtures.get(ctx.task.id) ?? [], graderFixture: ctx.loaded.graderFixtures.get(ctx.task.id) ?? [],
        attemptDir: ctx.evidence.attemptDir, outputs: ctx.task.outputs, allowUnconfined: ctx.allowUnconfined, workspace: ctx.workspace }), ctx.evidence);
      default: return fromGrader(gradeText(check, ctx.evidence.finalText), ctx.evidence);
    }
  } catch (error) {
    // Fail closed: a check that threw graded nothing.
    return checkResult(check.type, "error", "check-error", `the check failed to run: ${error instanceof Error ? error.message : String(error)}`, sessionRef(ctx.evidence));
  }
}

/**
 * One criterion from its check results. Every gating check must pass (an uncalibrated judge does not gate); a fail wins
 * over an error, an error over a skipped deterministic check, and a skipped check is never a pass. The reference is the
 * deciding check's, or on a pass every gating check's.
 */
export function combineChecks(id: string, requiredAsked: boolean | undefined, checks: readonly CheckResult[]): CriterionVerdict {
  const advisory = checks.every((check) => check.type === "llm_judge");
  const gating = checks.filter((check) => !(check.type === "llm_judge" && check.status === "not-run"));
  const decided = gating.find((check) => check.status === "fail") ?? gating.find((check) => check.status === "error")
    ?? gating.find((check) => check.status !== "pass") ?? (gating.length === 0 ? checks[0]! : null);
  const status: CheckStatus = decided === null ? "pass" : decided.status;
  const detail = decided === null ? `${gating.length} check(s) passed` : decided.detail;
  const judge = checks.find((check) => check.type === "llm_judge" && check.calibrationSha256);
  const refs = decided === null ? gating.map((check) => check.ref).filter((ref): ref is string => ref !== null) : decided.ref === null ? [] : [decided.ref];
  return { id, required: advisory ? false : requiredAsked ?? true, advisory, status, reason: decided?.reason ?? "ok", detail,
    ref: refs.length === 0 ? null : refs.join(" "), calibrationSha256: judge?.calibrationSha256 ?? null, checks };
}

/**
 * Every criterion of an attempt: the task's graders (already graded, unchanged) as required criteria `grader-1..n`,
 * then its named criteria, checked now. An unsealed session grades nothing: every criterion is `error`.
 */
export async function evaluateAttempt(ctx: EvaluationContext, graded: readonly GraderResult[]): Promise<CriterionVerdict[]> {
  if (!ctx.evidence.rows.some((row) => row.event_type === "session/close")) {
    const unsealed = checkResult("file", "error", "session-not-sealed", "the attempt session has no close row, so its evidence is incomplete and nothing is graded", sessionRef(ctx.evidence));
    return [...graded.map((grader, index) => combineChecks(`grader-${index + 1}`, true, [{ ...unsealed, type: grader.type }])),
      ...ctx.task.criteria.map((criterion) => combineChecks(criterion.id, criterion.required, criterion.checks.map((check) => ({ ...unsealed, type: check.type }))))];
  }
  const legacy = graded.map((grader, index) => combineChecks(`grader-${index + 1}`, true, [fromGrader(grader, ctx.evidence)]));
  const named: CriterionVerdict[] = [];
  for (const criterion of ctx.task.criteria) {
    const checks: CheckResult[] = [];
    for (const check of criterion.checks) checks.push(await runCheck(check, ctx));
    named.push(combineChecks(criterion.id, criterion.required, checks));
  }
  return [...legacy, ...named];
}

/** An attempt with criteria: pass only when every required criterion passes; a required fail beats a required error. */
export function verdictFromCriteria(criteria: readonly CriterionVerdict[]): "pass" | "fail" | "error" {
  const required = criteria.filter((criterion) => criterion.required);
  if (required.length === 0) return "error"; // the schema refuses this; nothing gating means nothing can pass
  if (required.some((criterion) => criterion.status === "fail")) return "fail";
  return required.every((criterion) => criterion.status === "pass") ? "pass" : "error";
}
