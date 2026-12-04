/**
 * HP-36: ranking harness variants by what an evaluator verified, score first and time only as a tiebreaker.
 *
 * The rule, in order:
 *  1. attempts passed, descending (an attempt passes only when every required criterion passed);
 *  2. required criteria passed, descending;
 *  3. optional criteria passed, descending (non-required and not advisory; advisory judge criteria never count);
 *  4. only between variants equal on 1-3: time, ascending, where time is model time plus tool time summed over every
 *     attempt (approval wait excluded). Two times within max(50 ms, 5 % of the smaller) are a tie. An unknown time
 *     (any attempt with a missing or inconsistent row) ranks below every known time and never wins a tiebreak; two
 *     unknown times tie;
 *  5. ties keep a stable order by variant id and share a rank.
 * Time never enters before step 4: a faster variant never outranks one with more passed attempts, more passed required
 * criteria or more passed optional criteria. (A variant with one failed required criterion can still outrank one whose
 * attempts all failed or errored: attempts passed come first.) Times are checked as finite, safe, non-negative
 * durations; anything else is unknown. Variants must have run the same suite (suite, fixture and grader-file digests, task selection and
 * attempts per task) on the same route (HL-14a: provider and model; with variant sections also base URL, step limit and
 * judge route); otherwise the call refuses, because their counts would not be comparable.
 *
 * Results without recorded grading conditions (from before the HP-36 review) are never ranked: their conditions are
 * unknown. A current run records its graders as required criteria `grader-1..n`, which count like any other. Variants
 * with a command check that ran unconfined are never ranked either.
 */
import { canonicalize } from "../utils/json.js";
import { scoredTimeMs, validDuration, type RunTiming } from "./runTiming.js";
import { admitGrading, gradingDifferences, type GradingAdmission, type GradingManifest } from "./gradingManifest.js";
import { variantSectionHolds, variantSectionProblem, type VariantSection } from "./variantFile.js";

export const TIE_TOLERANCE = { absoluteMs: 50, relative: 0.05 } as const;
export const RANKING_RULE = "attempts passed, then required criteria passed, then optional criteria passed; only then model+tool time (approval wait excluded), ties within max(50 ms, 5%); an unknown time ranks below every known one";

interface CriterionView { readonly required: boolean; readonly advisory?: boolean; readonly status: string }
interface AttemptView {
  readonly verdict: string;
  readonly criteria?: readonly CriterionView[];
  readonly timing?: RunTiming;
  readonly harnessDigest?: string | null;
  readonly variantDigest?: string | null;
}
/** The parts of an `amc.eval-results/v1` file ranking reads. */
export interface RankableResults {
  readonly suiteSha256: string;
  readonly fixtures: unknown;
  readonly graderFixtures?: unknown;
  readonly taskSelection: unknown;
  readonly attemptsPerTask: number;
  readonly tasks: ReadonlyArray<{ readonly taskId: string; readonly attempts: readonly AttemptView[] }>;
  /** The grading conditions as stored (absent, older or incomplete: unknown, never comparable). */
  readonly grading?: unknown;
  /** The provider and model as given (every results file has them). */
  readonly provider?: { readonly providerId: string; readonly model: string | null };
  /** HL-14a: a `--variant` run's arm and resolved route; absent, the role is unknown. */
  readonly variant?: unknown;
}

export interface VariantInput {
  /** The caller's name for the variant (the `evolve` lane passes its candidate id). */
  readonly id: string;
  /** The caller's harness digest for the variant, if it has one; reported, never used to order. */
  readonly harnessDigest?: string | null;
  readonly results: RankableResults;
}

export interface RankedVariant {
  readonly rank: number;
  readonly id: string;
  readonly harnessDigest: string | null;
  /** Distinct per-attempt variant digests the evaluator recorded (one when every attempt ran the same harness). */
  readonly recordedHarness: readonly string[];
  readonly attempts: number;
  readonly attemptsPassed: number;
  readonly requiredPassed: number;
  readonly requiredTotal: number;
  readonly optionalPassed: number;
  readonly timeMs: number | null;
  /** Why this variant shares the rank of the one above it, or null. */
  readonly tie: "same-score-time-within-tolerance" | "same-score-time-unknown" | null;
  /** HL-14a: the arm's variant id and role; absent for a results file without a variant section. */
  readonly variantId?: string;
  readonly role?: VariantSection["role"];
}

const sectionOf = (results: RankableResults): VariantSection | null => variantSectionHolds(results.variant) ? results.variant as VariantSection : null;

function measure(input: VariantInput): Omit<RankedVariant, "rank" | "tie"> {
  const section = sectionOf(input.results);
  const attempts = input.results.tasks.flatMap((task) => task.attempts);
  const criteria = attempts.flatMap((attempt) => attempt.criteria ?? []);
  const times = attempts.map((attempt) => attempt.timing === undefined ? null : scoredTimeMs(attempt.timing));
  const recorded = new Set(attempts.map((attempt) => attempt.variantDigest ?? attempt.harnessDigest ?? "unknown"));
  return { id: input.id, ...(section === null ? {} : { variantId: section.id, role: section.role }), harnessDigest: input.harnessDigest ?? null, recordedHarness: [...recorded].sort(), attempts: attempts.length,
    attemptsPassed: attempts.filter((attempt) => attempt.verdict === "pass").length,
    requiredPassed: criteria.filter((criterion) => criterion.required && criterion.status === "pass").length,
    requiredTotal: criteria.filter((criterion) => criterion.required).length,
    optionalPassed: criteria.filter((criterion) => !criterion.required && criterion.advisory !== true && criterion.status === "pass").length,
    timeMs: times.some((time) => time === null) ? null : validDuration(times.reduce<number>((sum, time) => sum + time!, 0)) };
}

const selection = (value: unknown): unknown => Array.isArray(value) ? [...value].map(String).sort() : value ?? null;
const sameSuite = (results: RankableResults): string => canonicalize({ suite: results.suiteSha256, fixtures: results.fixtures, graderFixtures: results.graderFixtures ?? {},
  selection: selection(results.taskSelection), attempts: results.attemptsPerTask });

/**
 * HL-14a: route fields two arms must share. Persona and switches may differ (they are what an arm varies). Tools and
 * allowed action classes come from the suite file, so the suite digest already pins them. Base URL, step limit and the
 * judge route are recorded only in a variant section, so an arm with one and an arm without one never compare.
 */
function routeDifferences(a: RankableResults, b: RankableResults): string[] {
  const [left, right] = [sectionOf(a), sectionOf(b)];
  if ((left === null) !== (right === null)) return ["route-not-recorded"];
  if (left === null || right === null) return []; // R2: files without a section rank exactly as before HL-14a
  // The model as given and as it resolved: a route that ignores the model name still differs by flag.
  const fields: Array<readonly [string, unknown, unknown]> = [["provider", a.provider?.providerId, b.provider?.providerId], ["model", a.provider?.model ?? null, b.provider?.model ?? null],
    ["provider", left.route.providerId, right.route.providerId], ["model", left.route.model, right.route.model],
    ["baseUrl", left.route.baseUrl, right.route.baseUrl], ["maxSteps", left.route.maxSteps, right.route.maxSteps], ["judge", left.judge, right.judge]];
  return [...new Set(fields.filter(([, x, y]) => x !== undefined && y !== undefined && canonicalize(x) !== canonicalize(y)).map(([field]) => field))];
}

interface NotComparable { readonly variant: string; readonly against: string; readonly differences: readonly string[] }
export type RankOutcome = { readonly status: "ranked"; readonly ranking: readonly RankedVariant[] } | { readonly status: "not-comparable"; readonly differences: readonly NotComparable[] };

/**
 * Why each variant cannot be ranked against the first: a different suite run, or grading conditions that are unknown,
 * unconfined (the same admission rule the baseline gate uses, decided on what actually ran) or different.
 */
function comparability(inputs: readonly VariantInput[]): NotComparable[] {
  const admitted = inputs.map((input) => ({ input, admission: admitGrading(input.results.grading) }));
  const inadmissible = admitted.filter(({ admission }) => admission.status !== "known").map(({ input, admission }) => ({ variant: input.id, against: input.id,
    differences: [admission.status === "unconfined" ? "unconfined-command-grades" : `grading-conditions-unknown: ${(admission as { reason: string }).reason}`] }));
  // R2: a variant section is read only when it is one this build writes; a malformed one is refused, naming the field.
  const malformed = inputs.flatMap((input) => { const problem = input.results.variant === undefined ? null : variantSectionProblem(input.results.variant);
    return problem === null ? [] : [{ variant: input.id, against: input.id, differences: [`variant-section-invalid: ${problem}`] }]; });
  if (inadmissible.length > 0 || malformed.length > 0) return [...malformed, ...inadmissible];
  const manifest = (index: number): GradingManifest => (admitted[index]!.admission as Extract<GradingAdmission, { status: "known" }>).manifest;
  return inputs.slice(1).flatMap((input, offset) => {
    const differences = [...(sameSuite(input.results) === sameSuite(inputs[0]!.results) ? [] : ["suite-or-attempts"]), ...gradingDifferences(manifest(0), manifest(offset + 1)),
      ...routeDifferences(inputs[0]!.results, input.results)];
    return differences.length === 0 ? [] : [{ variant: input.id, against: inputs[0]!.id, differences }];
  });
}

const scoreOrder = (a: Omit<RankedVariant, "rank" | "tie">, b: Omit<RankedVariant, "rank" | "tie">): number =>
  b.attemptsPassed - a.attemptsPassed || b.requiredPassed - a.requiredPassed || b.optionalPassed - a.optionalPassed;

function withinTolerance(a: number, b: number): boolean {
  return Math.abs(a - b) <= Math.max(TIE_TOLERANCE.absoluteMs, TIE_TOLERANCE.relative * Math.min(a, b));
}

/**
 * Ranks variants by the rule above; deterministic for the same inputs in any order. Variants that did not run the same
 * suite under the same grading conditions are not ranked: the outcome names each difference instead.
 */
export function rankVariants(inputs: readonly VariantInput[]): RankOutcome {
  if (inputs.length === 0) throw new Error("rankVariants needs at least one variant");
  if (new Set(inputs.map((input) => input.id)).size !== inputs.length) throw new Error("variant ids must be distinct");
  const ordered = [...inputs].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const differences = comparability(ordered);
  if (differences.length > 0) return { status: "not-comparable", differences };
  // Sort on the score keys and the exact time (unknown last), then mark ties in a separate pass: tolerance is not transitive, so it is never a comparator.
  const sorted = inputs.map(measure).sort((a, b) => scoreOrder(a, b)
    || (a.timeMs === null ? 1 : 0) - (b.timeMs === null ? 1 : 0) || (a.timeMs ?? 0) - (b.timeMs ?? 0) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const ranked: RankedVariant[] = [];
  sorted.forEach((variant, index) => {
    const above = ranked[index - 1];
    const tie = above === undefined || scoreOrder(above, variant) !== 0 ? null
      : above.timeMs === null && variant.timeMs === null ? "same-score-time-unknown" as const
        : above.timeMs === null || variant.timeMs === null ? null
        : withinTolerance(above.timeMs, variant.timeMs) ? "same-score-time-within-tolerance" as const : null;
    ranked.push({ ...variant, rank: tie === null ? index + 1 : above!.rank, tie });
  });
  return { status: "ranked", ranking: ranked };
}
