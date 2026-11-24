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
 * Time never enters before step 4, so a variant with a failed required criterion can never outrank one with more passes
 * however fast it is. Variants must have run the same suite (suite, fixture and grader-file digests, task selection and
 * attempts per task); otherwise the call refuses, because their counts would not be comparable.
 *
 * Results from before HP-36 still rank: their graders count as required criteria and their time is unknown.
 */
import { canonicalize } from "../utils/json.js";
import { scoredTimeMs, type RunTiming } from "./runTiming.js";

export const TIE_TOLERANCE = { absoluteMs: 50, relative: 0.05 } as const;
export const RANKING_RULE = "attempts passed, then required criteria passed, then optional criteria passed; only then model+tool time (approval wait excluded), ties within max(50 ms, 5%); an unknown time ranks below every known one";

interface CriterionView { readonly required: boolean; readonly advisory?: boolean; readonly status: string }
interface AttemptView {
  readonly verdict: string;
  readonly graders?: ReadonlyArray<{ readonly status: string }>;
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
}

function criteriaOf(attempt: AttemptView): readonly CriterionView[] {
  return attempt.criteria ?? (attempt.graders ?? []).map((grader) => ({ required: true, status: grader.status }));
}

function measure(input: VariantInput): Omit<RankedVariant, "rank" | "tie"> {
  const attempts = input.results.tasks.flatMap((task) => task.attempts);
  const criteria = attempts.flatMap(criteriaOf);
  const times = attempts.map((attempt) => attempt.timing === undefined ? null : scoredTimeMs(attempt.timing));
  const recorded = new Set(attempts.map((attempt) => attempt.variantDigest ?? attempt.harnessDigest ?? "unknown"));
  return { id: input.id, harnessDigest: input.harnessDigest ?? null, recordedHarness: [...recorded].sort(), attempts: attempts.length,
    attemptsPassed: attempts.filter((attempt) => attempt.verdict === "pass").length,
    requiredPassed: criteria.filter((criterion) => criterion.required && criterion.status === "pass").length,
    requiredTotal: criteria.filter((criterion) => criterion.required).length,
    optionalPassed: criteria.filter((criterion) => !criterion.required && criterion.advisory !== true && criterion.status === "pass").length,
    timeMs: times.some((time) => time === null) ? null : times.reduce<number>((sum, time) => sum + time!, 0) };
}

const sameSuite = (results: RankableResults): string => canonicalize({ suite: results.suiteSha256, fixtures: results.fixtures, graderFixtures: results.graderFixtures ?? {},
  selection: results.taskSelection, attempts: results.attemptsPerTask });

const scoreOrder = (a: Omit<RankedVariant, "rank" | "tie">, b: Omit<RankedVariant, "rank" | "tie">): number =>
  b.attemptsPassed - a.attemptsPassed || b.requiredPassed - a.requiredPassed || b.optionalPassed - a.optionalPassed;

function withinTolerance(a: number, b: number): boolean {
  return Math.abs(a - b) <= Math.max(TIE_TOLERANCE.absoluteMs, TIE_TOLERANCE.relative * Math.min(a, b));
}

/** Ranks variants by the rule above; deterministic for the same inputs. */
export function rankVariants(inputs: readonly VariantInput[]): RankedVariant[] {
  if (inputs.length === 0) throw new Error("rankVariants needs at least one variant");
  if (new Set(inputs.map((input) => input.id)).size !== inputs.length) throw new Error("variant ids must be distinct");
  const suite = sameSuite(inputs[0]!.results);
  const other = inputs.find((input) => sameSuite(input.results) !== suite);
  if (other !== undefined) throw new Error(`variant ${other.id} ran a different suite, fixtures, task selection or attempt count than ${inputs[0]!.id}; their counts are not comparable`);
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
  return ranked;
}
