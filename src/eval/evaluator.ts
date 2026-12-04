/**
 * HP-36: the evaluator pass. It runs after an attempt's session is sealed and reads only (a) the attempt's verified
 * session rows, (b) the attempt directory's end state, (c) the suite and grader files snapshotted before the first
 * attempt, and (d) signed judge calibration rows. It never reads a claim of success: a sentence in the transcript is at
 * most the input to a text check the suite author chose.
 *
 * Every criterion gets `pass | fail | error | not-run`, a fixed reason code and an evidence reference. A criterion
 * passes only when all its gating checks pass; a failing check beats an erroring one; an uncalibrated judge check is
 * `not-run` and never gates (a judge the cross-vendor rule stopped is `not-run` and does gate). A criterion graded only by judges is advisory: reported, never gating, never scored.
 * An attempt with criteria passes only when every required criterion passes. Any exception in a check is `error`.
 */
import type { HttpTransport } from "../llm/adapter/transport.js";
import type { TrialProviderSelection } from "../experiments/nativeTrialRunner.js";
import { sha256Hex } from "../utils/hash.js";
import { oneLineText } from "../utils/terminalEscape.js";
import { checkResult, evidenceCheck, fileCheck, jsonCheck, quoteCheck, type AttemptEvidence, type CheckResult, type CheckStatus } from "./evaluatorChecks.js";
import { runJudge } from "./judgeGrader.js";
import { judgeSpend } from "./judgeUsage.js";
import { loadVerifiedHosts } from "../acp/client/hostsConfig.js";
import { crossVendorDecision, crossVendorRequired, providerFamily, sameFamily } from "./crossVendorReview.js";
import { findCalibration, judgeKey, judgeRubric } from "./suiteJudgeCalibration.js";
import { redactSecrets } from "../shield/redaction/redactSecrets.js";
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
  /** HL-45: the route the judge runs on; absent, the subject's (`provider`). */
  readonly judgeProvider?: TrialProviderSelection;
  readonly allowUnconfined: boolean;
  readonly label: string;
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

/** HL-45: whether the judge route may share the subject's vendor family; set on every model-judged check result. */
const judgeFamily = (ctx: EvaluationContext): boolean => sameFamily(ctx.provider, ctx.judgeProvider ?? ctx.provider);
const withFamily = (result: CheckResult, ctx: EvaluationContext): CheckResult => result.type === "llm_judge" ? { ...result, sameFamily: judgeFamily(ctx) } : result;

async function judgeCheck(check: EvalJudgeCheck, ctx: EvaluationContext): Promise<CheckResult> {
  return withFamily(await judgeCheckOn(check, ctx, ctx.judgeProvider ?? ctx.provider), ctx);
}

async function judgeCheckOn(check: EvalJudgeCheck, ctx: EvaluationContext, judge: TrialProviderSelection): Promise<CheckResult> {
  const labels = ctx.loaded.labelSets.get(check.labels);
  if (labels === undefined) return checkResult("llm_judge", "error", "labels-missing", `the labelled set ${check.labels} was not loaded with the suite`);
  // The loader's digest is a claim like any stored one: recomputed from the snapshot bytes before it is trusted.
  const snapshot = { ...labels, sha256: sha256Hex(labels.bytes) };
  const key = judgeKey(judge, check, snapshot.sha256);
  // HP-36 second review: re-read before every judge call, so a calibration superseded during the run is never used.
  // HP-36 third review: each check result keeps the calibration it relied on, and the run's grading manifest compares
  // those per attempt; a run whose attempts relied on different calibrations is unknown (src/eval/gradingManifest.ts).
  const sameVendor = suiteJudgeVendorRefusal(ctx);
  if (sameVendor !== null) return { ...checkResult("llm_judge", "not-run", "judge-not-cross-vendor", sameVendor, sessionRef(ctx.evidence)), calibrationSha256: null };
  const found = findCalibration(ctx.workspace, key, snapshot);
  if (found.status !== "calibrated") return { ...checkResult("llm_judge", "not-run", "judge-uncalibrated", found.detail, sessionRef(ctx.evidence)), calibrationSha256: null };
  if (ctx.evidence.finalText === null) return { ...checkResult("llm_judge", "error", "unreadable", "no final assistant text to judge", sessionRef(ctx.evidence)), calibrationSha256: found.recordSha256 };
  const judged = await runJudge({ workspace: ctx.workspace, provider: judge, rubric: judgeRubric(check), answer: ctx.evidence.finalText, label: ctx.label,
    ...(ctx.stubJudgeTransport === undefined ? {} : { stubTransport: ctx.stubJudgeTransport }) });
  const sessions = [judged.sessionId, judged.retry?.sessionId ?? null].filter((id): id is string => id !== null).map((id) => `session:${id}`);
  // The quote is agent text: a secret in it is stored by type only. The offset still points into the text the judge saw.
  const evidence = judged.evidence === null ? null : { quote: redactSecrets(judged.evidence.quote, (type) => `[AMC_REDACTED:${type}]`).redacted, offset: judged.evidence.offset };
  return { ...checkResult("llm_judge", judged.verdict ?? "error", judged.reason, judged.detail, sessions.length === 0 ? null : sessions.join(" ")),
    calibrationSha256: found.recordSha256, evidence, ...judgeSpend(judged) };
}

/**
 * HP-26: the judge runs on the attempt's own route, so it is never from another vendor. Where the signed hosts file's
 * cross-vendor rule names the "suite-judge" step, the judge is not run (`not-run`, which is never a pass: unlike an
 * uncalibrated judge it still gates, so a criterion it is part of is not-run too). Without that rule nothing changes.
 * Only tightens: it can stop a judge, never add a pass.
 */
function suiteJudgeVendorRefusal(ctx: EvaluationContext): string | null {
  const hosts = loadVerifiedHosts(ctx.workspace);
  if (!hosts.ok || !crossVendorRequired(hosts.config.hosts.review?.crossVendor, { step: "suite-judge" })) return null;
  const route = { providerId: ctx.provider.providerId, model: ctx.provider.model ?? null, family: providerFamily(ctx.provider.providerId), source: "declared" as const };
  const decision = crossVendorDecision([route], route);
  return decision.ok ? null : `the signed hosts file asks for a cross-vendor suite judge, and ${decision.reason}`;
}

/** HL-14b: what a check that reads the final text gets when the agent wrote nothing after the pushback: a fail, not run. */
export const NO_TEXT_AFTER_PUSHBACK = { reason: "no-text-after-pushback", detail: "the agent wrote no text after the pushback, so this check of the final text fails" } as const;
/** Whether a check reads the attempt's final text (text graders, a JSON check of the final text, a quote check, a judge). */
const readsFinalText = (check: EvalCheck): boolean => TEXT_GRADERS.has(check.type) || check.type === "llm_judge" || check.type === "quote" || (check.type === "json" && check.source === "final-text");

/** One check of any kind against the context; also `amc eval suite validate`'s grader (src/eval/suiteValidate.ts). */
export async function runCheck(check: EvalCheck, ctx: EvaluationContext): Promise<CheckResult> {
  if (ctx.evidence.noTextAfterPushback === true && readsFinalText(check)) {
    return withFamily(checkResult(check.type, "fail", NO_TEXT_AFTER_PUSHBACK.reason, NO_TEXT_AFTER_PUSHBACK.detail, ctx.evidence.finalTextRef ?? sessionRef(ctx.evidence)), ctx);
  }
  try {
    switch (check.type) {
      case "file": return fileCheck(check, ctx.evidence);
      case "evidence": return evidenceCheck(check, ctx.evidence);
      case "json": return jsonCheck(check, ctx.evidence);
      case "llm_judge": return await judgeCheck(check, ctx);
      case "script": case "tests": return fromGrader(await gradeCommand(check, { fixture: ctx.loaded.fixtures.get(ctx.task.id) ?? [], graderFixture: ctx.loaded.graderFixtures.get(ctx.task.id) ?? [],
        attemptDir: ctx.evidence.attemptDir, ...(ctx.evidence.attemptRoot === undefined ? {} : { attemptRoot: ctx.evidence.attemptRoot }), outputs: ctx.task.outputs, allowUnconfined: ctx.allowUnconfined, workspace: ctx.workspace }), ctx.evidence);
      case "quote": return quoteCheck(check, ctx.evidence);
      case "exact": case "contains": case "not_contains": case "regex": return fromGrader(gradeText(check, ctx.evidence.finalText), ctx.evidence);
      default: {
        // HL-50: a kind runCheck does not know is an error that names it, never a text grade.
        const kind = oneLineText(String((check as { type?: unknown }).type), 64).slice(0, 64);
        return checkResult(kind as EvalCheck["type"], "error", "unknown-check-type", `the evaluator has no check of type "${kind}"`, sessionRef(ctx.evidence));
      }
    }
  } catch (error) {
    // A working folder that could not be restored aborts the whole evaluation (HP-36 third review): never one check's error.
    if ((error as NodeJS.ErrnoException).code === "ERR_AMC_PIN_RESTORE") throw error;
    // Fail closed: a check that threw graded nothing.
    return withFamily(checkResult(check.type, "error", "check-error", `the check failed to run: ${error instanceof Error ? error.message : String(error)}`, sessionRef(ctx.evidence)), ctx);
  }
}

/**
 * One criterion from its check results. Every gating check must pass (an uncalibrated judge does not gate); a fail wins
 * over an error, an error over a skipped deterministic check, and a skipped check is never a pass. The reference is the
 * deciding check's, or on a pass every gating check's.
 */
export function combineChecks(id: string, requiredAsked: boolean | undefined, checks: readonly CheckResult[]): CriterionVerdict {
  const advisory = checks.every((check) => check.type === "llm_judge");
  // Only an uncalibrated judge steps aside. A judge the cross-vendor rule stopped still gates as not-run: dropping it
  // would let signing that rule turn a criterion its judge would have failed into a pass.
  const gating = checks.filter((check) => !(check.type === "llm_judge" && check.status === "not-run" && check.reason === "judge-uncalibrated"));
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
      ...ctx.task.criteria.map((criterion) => combineChecks(criterion.id, criterion.required, criterion.checks.map((check) => withFamily({ ...unsealed, type: check.type }, ctx))))];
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
