/**
 * HL-14 and HL-17: the lines `amc eval suite run` and `rank` print for a task's expected time, the pass rate by tag
 * and the judge's usage. Every string from a suite file goes through oneLineText.
 */
import { nearestRank } from "./experiments/stats.js";
import type { LoadedSuite } from "./eval/suiteLoader.js";
import type { EvalResults } from "./eval/suiteRunner.js";
import type { TagSummary } from "./eval/suiteScoring.js";
import type { JudgeUsage } from "./eval/judgeUsage.js";
import { oneLineText } from "./utils/terminalEscape.js";

/** HL-14: a task's median attempt time beside the time its author expects; information only, never a verdict. */
export function describeExpected(loaded: LoadedSuite, task: EvalResults["tasks"][number]): string {
  const expected = loaded.suite.tasks.find((candidate) => candidate.id === task.taskId)?.expectedDurationMs;
  if (expected === undefined || task.attempts.length === 0) return "";
  return `  time p50 ${nearestRank(task.attempts.map((attempt) => attempt.durationMs), 0.5)} ms, expected ${expected} ms (information, not scored)`;
}

const percent = (value: number): string => `${(value * 100).toFixed(1)}%`;

/** HL-14: one line per tag, `ordinary` first as stored; a tag with no graded attempt prints n 0 and no rate. */
export function describeByTag(byTag: readonly TagSummary[] | undefined): string[] {
  return (byTag ?? []).map((row) => `  tag ${oneLineText(row.tag, 120)}: ${row.tasks.length} task(s), ${row.graded === 0 ? "n 0, no rate"
    : `${row.passes}/${row.graded} graded attempt(s) passed (${percent(row.passRate ?? 0)}), 95% CI ${row.wilson95 === null ? "n/a" : `${percent(row.wilson95.lower)}–${percent(row.wilson95.upper)}`}`}`);
}

/** HL-14: under `rank`, each arm's `ordinary` row when any arm has one, in rank order; a count, never a verdict. */
export function describeOrdinary(arms: ReadonlyArray<{ readonly id: string; readonly results: Pick<EvalResults, "summary"> }>): string[] {
  const row = (arm: (typeof arms)[number]) => arm.results.summary.byTag?.find((candidate) => candidate.tag === "ordinary");
  if (!arms.some((arm) => row(arm) !== undefined)) return [];
  return ["  ordinary tasks per arm (not a verdict):", ...arms.map((arm) => {
    const found = row(arm);
    return `    ${oneLineText(arm.id, 120)}: ${found === undefined ? "no ordinary tag" : found.graded === 0 ? "ordinary n 0, no rate" : `ordinary ${found.passes}/${found.graded} graded attempt(s) passed`}`;
  })];
}

/** HL-17: one line under the run summary, only when a judge session ran; an unreported figure says so, never 0. */
export function describeJudgeUsage(judge: JudgeUsage | undefined): string[] {
  if (judge === undefined) return [];
  const cost = judge.costUsd === null ? "unreported" : `$${judge.costUsd.toFixed(6)}`;
  return [`  judge: ${judge.sessions} session(s); tokens ${judge.tokens === null ? "unreported" : judge.tokens}; cost ${cost}${judge.complete ? "" : " (incomplete)"}`];
}
