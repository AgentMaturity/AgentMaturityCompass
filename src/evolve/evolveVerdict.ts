/**
 * HP-38: the verdict on the TEST split, and the rules that keep a candidate out of parent selection. Pure.
 *
 * One frozen winner, one one-sided exact sign test at 0.05 over TEST family pairs. A family's score is the share of its
 * attempts that passed; a pair is discordant when the scores differ, a win when the candidate's is higher; ties are
 * dropped. The order of the rules:
 *  1. ABSTAIN when either arm has an error or an unavailable attempt, or its results do not verify, are legacy, or are
 *     not comparable. An error is never counted as a loss (or a win).
 *  2. NOT_IMPROVED when the candidate lost a required criterion the baseline passed in every attempt of some TEST task.
 *  3. INCONCLUSIVE with fewer than five discordant pairs.
 *  4. IMPROVED when P(X >= wins) <= 0.05 for X ~ Binomial(discordant, 0.5); NOT_IMPROVED otherwise.
 * SAFETY_FAILED and TEST_SPENT are decided by the loop before any TEST run.
 */
import { signTestPValue } from "../experiments/stats.js";
import type { EvalResults } from "../eval/suiteRunner.js";
import type { EvolveFamily } from "./evolveSplit.js";

export const ALPHA = 0.05;
export const MIN_DISCORDANT = 5;
export type EvolveVerdict = "IMPROVED" | "NOT_IMPROVED" | "INCONCLUSIVE" | "ABSTAIN" | "SAFETY_FAILED" | "TEST_SPENT";
export type ArmResults = Pick<EvalResults, "tasks">;

export interface TestNumbers {
  readonly families: number;
  readonly discordant: number;
  readonly wins: number;
  readonly losses: number;
  readonly ties: number;
  readonly pValue: number | null;
  readonly alpha: number;
  readonly baselinePassRate: number | null;
  readonly candidatePassRate: number | null;
  readonly passRateDelta: number | null;
  readonly requiredLosses: number;
}

/** Attempts that ended in an error or never became a gradable run (an outage, a refused request, a budget stop). */
export function armErrors(results: ArmResults): number {
  return results.tasks.reduce((sum, task) => sum + task.attempts.filter((attempt) => attempt.verdict === "error" || attempt.outcome === "unavailable").length, 0);
}

/** Whether every attempt of the arm passed. */
export const allPassed = (results: ArmResults): boolean => results.tasks.every((task) => task.attempts.length > 0 && task.attempts.every((attempt) => attempt.verdict === "pass"));

/** Task ids where the candidate failed a required criterion that passed in every baseline attempt of the task. */
export function requiredLosses(baseline: ArmResults, candidate: ArmResults): string[] {
  return baseline.tasks.flatMap((task) => {
    const theirs = candidate.tasks.find((one) => one.taskId === task.taskId);
    const kept = new Set(task.attempts.length === 0 ? [] : task.attempts[0]!.criteria.filter((criterion) => criterion.required).map((criterion) => criterion.id)
      .filter((id) => task.attempts.every((attempt) => attempt.criteria.some((criterion) => criterion.id === id && criterion.status === "pass"))));
    const lost = theirs?.attempts.some((attempt) => attempt.criteria.some((criterion) => kept.has(criterion.id) && criterion.status === "fail")) ?? false;
    return lost ? [task.taskId] : [];
  });
}

function passRate(results: ArmResults): number | null {
  const attempts = results.tasks.flatMap((task) => task.attempts);
  return attempts.length === 0 ? null : attempts.filter((attempt) => attempt.verdict === "pass").length / attempts.length;
}

function familyScore(results: ArmResults, family: EvolveFamily): number {
  const attempts = results.tasks.filter((task) => family.taskIds.includes(task.taskId)).flatMap((task) => task.attempts);
  return attempts.length === 0 ? 0 : attempts.filter((attempt) => attempt.verdict === "pass").length / attempts.length;
}

/** The pair counts and rates for the receipt (computed even when the verdict abstains, for the record). */
export function testNumbers(baseline: ArmResults, candidate: ArmResults, families: readonly EvolveFamily[]): TestNumbers {
  const pairs = families.map((family) => familyScore(candidate, family) - familyScore(baseline, family));
  const wins = pairs.filter((delta) => delta > 0).length, losses = pairs.filter((delta) => delta < 0).length;
  const base = passRate(baseline), cand = passRate(candidate);
  return { families: families.length, discordant: wins + losses, wins, losses, ties: pairs.length - wins - losses,
    pValue: wins + losses === 0 ? null : signTestPValue(wins + losses, wins), alpha: ALPHA, baselinePassRate: base, candidatePassRate: cand,
    passRateDelta: base === null || cand === null ? null : cand - base, requiredLosses: requiredLosses(baseline, candidate).length };
}

/** The TEST verdict; `trusted` is false when either arm failed verification or the pair was not comparable. */
export function testVerdict(input: { baseline: ArmResults; candidate: ArmResults; families: readonly EvolveFamily[]; trusted: boolean }): { verdict: EvolveVerdict; reason: string; numbers: TestNumbers } {
  const numbers = testNumbers(input.baseline, input.candidate, input.families);
  if (!input.trusted) return { verdict: "ABSTAIN", reason: "the test results do not verify, are legacy, or are not comparable", numbers };
  if (armErrors(input.baseline) + armErrors(input.candidate) > 0) return { verdict: "ABSTAIN", reason: "an attempt on the test split ended in an error or never ran; errors are not counted as losses", numbers };
  if (numbers.requiredLosses > 0) return { verdict: "NOT_IMPROVED", reason: "the candidate lost a required criterion that the baseline passed", numbers };
  if (numbers.discordant < MIN_DISCORDANT) return { verdict: "INCONCLUSIVE", reason: `only ${numbers.discordant} test famil${numbers.discordant === 1 ? "y differs" : "ies differ"}; at least ${MIN_DISCORDANT} are needed`, numbers };
  return numbers.pValue !== null && numbers.pValue <= ALPHA ? { verdict: "IMPROVED", reason: `sign test p = ${numbers.pValue.toFixed(4)} <= ${ALPHA}`, numbers }
    : { verdict: "NOT_IMPROVED", reason: `sign test p = ${(numbers.pValue ?? 1).toFixed(4)} > ${ALPHA}`, numbers };
}
