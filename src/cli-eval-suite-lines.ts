/**
 * HL-14 and HL-17: the lines `amc eval suite run` and `rank` print for a task's expected time, the pass rate by tag
 * and the judge's usage. Every string from a suite file goes through oneLineText.
 */
import { nearestRank } from "./experiments/stats.js";
import type { LoadedSuite } from "./eval/suiteLoader.js";
import type { EvalResults } from "./eval/suiteRunner.js";
import { oneLineText } from "./utils/terminalEscape.js";

/** HL-14: a task's median attempt time beside the time its author expects; information only, never a verdict. */
export function describeExpected(loaded: LoadedSuite, task: EvalResults["tasks"][number]): string {
  const expected = loaded.suite.tasks.find((candidate) => candidate.id === task.taskId)?.expectedDurationMs;
  if (expected === undefined || task.attempts.length === 0) return "";
  return `  time p50 ${nearestRank(task.attempts.map((attempt) => attempt.durationMs), 0.5)} ms, expected ${expected} ms (information, not scored)`;
}
