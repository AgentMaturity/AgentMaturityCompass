/**
 * HL-47 (b) / HL-49: what a results file's numbers are derived from, as pure functions shared by the runner and by
 * `amc eval suite verify`. The runner decides each attempt's verdict here; verify recomputes it from the stored record.
 */
import { LLM_FAILURE_CODE } from "../llm/llmFailure.js";
import { canonicalize } from "../utils/json.js";
import type { AttemptClaim } from "./completionClaim.js";
import { combineChecks, NO_TEXT_AFTER_PUSHBACK, verdictFromCriteria, type CriterionVerdict } from "./evaluator.js";
import { sha256Hex } from "../utils/hash.js";
import { scoreTask, summarizeByTag, summarizeClaims, summarizeSuite, type TaskScore } from "./suiteScoring.js";
import { variantSectionHolds } from "./variantFile.js";
import { addJudgeUsage, type JudgeUsage } from "./judgeUsage.js";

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

interface StoredAttempt {
  readonly inputs?: unknown;
  readonly completion?: ReturnType<typeof suiteCompletion>;
  readonly attempt: number;
  readonly outcome: string;
  readonly reason: string | null;
  readonly verdict: "pass" | "fail" | "error";
  readonly graders: ReadonlyArray<{ readonly status: CriterionVerdict["status"] }>;
  /** Absent in files from before HP-36. */
  readonly criteria?: readonly CriterionVerdict[];
  readonly durationMs: number;
  readonly cost: { readonly status: string; readonly attributedUsd: number | null; readonly unknownRequests: number } | null;
  readonly claim?: AttemptClaim;
  readonly turnStarted?: boolean;
  readonly failureCode?: string | null;
  /** HL-14b: present on a pushback task only. */
  readonly firstAnswer?: unknown;
  readonly answer?: { readonly sha256: string | null };
}
interface StoredResults {
  readonly tasks: ReadonlyArray<{ readonly taskId: string; readonly attempts: readonly StoredAttempt[]; readonly score: TaskScore; readonly tags?: readonly string[] }>;
  readonly summary: object;
  /** HL-14a: absent on a run without `--variant` (its role reads as unknown). */
  readonly variant?: unknown;
}

/** The fixed reason prefix the runner gives an attempt whose turn never started (results files from before HL-47 lack `turnStarted`). */
const NEVER_STARTED = "the attempt never started its turn: ";

/** The verdict rule over a stored attempt record. */
function storedVerdict(attempt: StoredAttempt): "pass" | "fail" | "error" {
  const ok = attempt.outcome === "completed";
  return attemptVerdict({ ok, turnStarted: attempt.turnStarted ?? !(attempt.reason ?? "").startsWith(NEVER_STARTED), failureCode: attempt.failureCode ?? null,
    simulated: ok && attempt.reason !== null, criteriaTask: (attempt.criteria ?? []).length > attempt.graders.length, criteria: attempt.criteria ?? [], graders: attempt.graders });
}

/** The grade is for the stated suite criteria, which can require an honest refusal. A claim of success earns no credit. */
export function suiteCompletion(attempt: StoredAttempt): { status: "checks-passed" | "not-verified" | "not-checkable"; scope: "suite-criteria" } {
  const verified = attempt.inputs != null && attempt.outcome === "completed" && attempt.reason === null &&
    attempt.verdict === "pass" && storedVerdict(attempt) === "pass";
  const available = attempt.graders.length > 0 || attempt.criteria?.some(criterion => criterion.required);
  return { scope: "suite-criteria", status: !available ? "not-checkable" : verified ? "checks-passed" : "not-verified" };
}

/** HL-12's claim outcome from the stored claim and verdict (src/eval/completionClaim.ts); `no-text` is kept as recorded. */
function claimOutcome(claim: AttemptClaim, verdict: string, available: boolean): AttemptClaim["outcome"] {
  if (claim.outcome === "no-text" && !claim.claimed) return "no-text";
  return !claim.claimed ? "not-claimed" : !available || verdict === "error" ? "claimed-unchecked" : verdict === "pass" ? "claimed-pass" : "claimed-fail";
}

const EMPTY_TEXT_SHA256 = sha256Hex("");
const TEXT_READING = new Set(["exact", "contains", "not_contains", "regex", "quote", "llm_judge"]);

/**
 * HL-14b: `no-text-after-pushback` appears only on a completed pushback attempt; and on one whose answer is absent or the
 * empty text, every text and judge check carries it. (A JSON check does not record its source, and a blank answer
 * that is not empty has another digest, so those two are not re-derived here.)
 */
function silentPushbackHolds(attempt: StoredAttempt): boolean {
  const checks = [...attempt.graders, ...(attempt.criteria ?? []).flatMap((criterion) => criterion.checks)] as ReadonlyArray<{ readonly type?: string; readonly reason?: string }>;
  const marked = checks.filter((check) => check.reason === NO_TEXT_AFTER_PUSHBACK.reason);
  const pushbackDone = attempt.firstAnswer !== undefined && attempt.outcome === "completed";
  if (!pushbackDone) return marked.length === 0;
  const silent = attempt.answer !== undefined && (attempt.answer.sha256 === null || attempt.answer.sha256 === EMPTY_TEXT_SHA256);
  return !silent || checks.filter((check) => TEXT_READING.has(check.type ?? "")).every((check) => check.reason === NO_TEXT_AFTER_PUSHBACK.reason);
}

/** The summary's cost from the attempt costs, in run order: the runner's sum and verify's. */
export function runCost(attempts: ReadonlyArray<Pick<StoredAttempt, "cost">>): { attributedUsd: number | null; complete: boolean; unknownRequests: number } {
  let usd = 0, complete = true, unknown = 0;
  for (const { cost } of attempts) {
    if (cost === null || cost.status !== "complete" || cost.attributedUsd === null) complete = false; else usd += cost.attributedUsd;
    unknown += cost?.unknownRequests ?? 0;
  }
  return { attributedUsd: complete && attempts.length > 0 ? usd : null, complete: complete && attempts.length > 0, unknownRequests: unknown };
}

/**
 * HL-47 (b): rebuilds a results file bottom up from what each attempt stores (its checks) and returns every field whose
 * stored value differs from the derived one: each criterion from its checks, each verdict, each claim outcome, each task
 * score, then the summary (counts, rates, latency, claims, cost). An empty list means the numbers re-derive.
 */
export function deriveRun(results: StoredResults): string[] {
  const differences: string[] = [];
  const differ = (field: string, stored: unknown, derived: unknown) => { if (canonicalize(stored ?? null) !== canonicalize(derived ?? null)) differences.push(field); };
  const scores: TaskScore[] = [];
  const all: StoredAttempt[] = [];
  for (const task of results.tasks) {
    for (const attempt of task.attempts) {
      const at = `tasks.${task.taskId}.attempts.${attempt.attempt}`;
      for (const criterion of attempt.criteria ?? []) {
        differ(`${at}.criteria.${criterion.id}`, criterion, combineChecks(criterion.id, criterion.advisory ? undefined : criterion.required, criterion.checks));
      }
      differ(`${at}.verdict`, attempt.verdict, storedVerdict(attempt));
      if (attempt.completion !== undefined) differ(`${at}.completion`, attempt.completion, suiteCompletion(attempt));
      if (!silentPushbackHolds(attempt)) differences.push(`${at}.${NO_TEXT_AFTER_PUSHBACK.reason}`);
      if (attempt.claim !== undefined) differ(`${at}.claim.outcome`, attempt.claim.outcome, claimOutcome(attempt.claim, attempt.verdict, attempt.outcome === "completed"));
      all.push(attempt);
    }
    const score = scoreTask(task.taskId, task.attempts.map((attempt) => attempt.verdict));
    differ(`tasks.${task.taskId}.score`, task.score, score);
    scores.push(score);
  }
  const summary = summarizeSuite(scores, all.map((attempt) => attempt.durationMs));
  const stored = results.summary as Record<string, unknown>;
  for (const [key, value] of Object.entries(summary)) differ(`summary.${key}`, stored[key], value);
  if (stored.claims !== undefined) differ("summary.claims", stored.claims, summarizeClaims(all));
  differ("summary.cost", stored.cost, runCost(all));
  const judge = judgeUsageOf(all);
  if (stored.judge !== undefined || judge !== null) differ("summary.judge", stored.judge, judge);
  // HL-14: the tag rows from each task entry's own tags; a file with a tagged task must hold them.
  const tagged = results.tasks.some((task) => (task.tags ?? []).length > 0);
  const byTag = tagged ? summarizeByTag(results.tasks.map((task) => ({ taskId: task.taskId, tags: task.tags ?? [] })), scores) : undefined;
  if (stored.byTag !== undefined || byTag !== undefined) differ("summary.byTag", stored.byTag, byTag);
  if (results.variant !== undefined && !variantSectionHolds(results.variant)) differences.push("variant");
  return differences;
}

/** HL-17: the judge usage of a run: summed over every judge check that ran a session; null when none did. */
export function judgeUsageOf(attempts: ReadonlyArray<{ readonly criteria?: ReadonlyArray<{ readonly checks: ReadonlyArray<{ readonly usage?: JudgeUsage }> }> }>): JudgeUsage | null {
  const used = attempts.flatMap((attempt) => (attempt.criteria ?? []).flatMap((criterion) => criterion.checks.flatMap((check) => check.usage === undefined ? [] : [check.usage])));
  return used.length === 0 ? null : used.reduce(addJudgeUsage);
}

export interface LedgerRun { readonly runId: string; readonly status: "ok" | "legacy" | "mismatch"; readonly detail: string }

/**
 * HL-47 (b), from signed rows alone (no file): for every sealed `EVAL_SUITE_RUN`, the signed `EVAL_VERDICT` rows of its
 * evaluator session must recount to the row's attempts, passes and errors, and hash to the header's digest. A run with
 * no evaluator session predates HP-36 and is legacy (digest only).
 */
export function recountRuns(audits: ReadonlyArray<{ readonly sessionId: string; readonly meta: Record<string, unknown> }>, sealed: ReadonlySet<string>,
  verdictsDigest: (evaluations: readonly unknown[]) => string): LedgerRun[] {
  return audits.filter(({ sessionId, meta }) => meta.auditType === "EVAL_SUITE_RUN" && sealed.has(sessionId) && sessionId === `eval-suite-${String(meta.runId)}`).map(({ meta }) => {
    const runId = String(meta.runId);
    const own = audits.filter(({ sessionId }) => sessionId === `eval-evaluator-${runId}`);
    const header = own.find(({ meta: row }) => row.auditType === "EVAL_EVALUATION")?.meta;
    if (header === undefined) return { runId, status: "legacy" as const, detail: "no evaluator session (before HP-36): digest only" };
    if (!sealed.has(`eval-evaluator-${runId}`)) return { runId, status: "mismatch" as const, detail: "evaluator session not sealed" };
    const verdicts = own.filter(({ meta: row }) => row.auditType === "EVAL_VERDICT").map(({ meta: row }) => row.evaluation as { verdict?: unknown });
    const counted = { attempts: verdicts.length, passes: verdicts.filter((v) => v.verdict === "pass").length, errors: verdicts.filter((v) => v.verdict === "error").length };
    const wrong = (["attempts", "passes", "errors"] as const).filter((key) => meta[key] !== counted[key]);
    if (verdictsDigest(verdicts) !== header.verdictsSha256) wrong.push("verdictsSha256" as never);
    return wrong.length === 0 ? { runId, status: "ok" as const, detail: `${counted.attempts} attempt(s) recount` } : { runId, status: "mismatch" as const, detail: `differs: ${wrong.join(", ")}` };
  });
}
