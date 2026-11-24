/**
 * HP-36 review (blocker 2): the grading conditions of a run, pinned in its results and its baseline. Two runs are
 * comparable, for ranking and for the baseline gate, only when these are the same: the evaluator implementation digest,
 * the private grader files (digest and mode), the visible fixtures (digest and mode), every task's graders, criteria and
 * declared outputs, every judge check's configuration and the calibration it relied on, the confinement mode of command
 * graders, and the task selection (sorted). A results file without a manifest (from before) has unknown conditions and
 * is never treated as comparable.
 */
import { sha256Hex } from "../utils/hash.js";
import { canonicalize } from "../utils/json.js";
import type { TrialProviderSelection } from "../experiments/nativeTrialRunner.js";
import { evaluatorDigest } from "./evaluatorIdentity.js";
import { findCalibration, judgeKey, type CalibrationLookup } from "./suiteJudgeCalibration.js";
import { fixtureManifest, type LoadedSuite } from "./suiteLoader.js";
import type { EvalTask } from "./suiteSchema.js";

export interface GradingManifest {
  readonly schema: "amc.eval-grading/v1";
  readonly evaluatorDigest: string;
  readonly graderMode: "confined-or-refused" | "unsafe-unconfined-allowed";
  /** How command checks actually ran, as `<backend>:<confined|unconfined|refused>`, sorted and distinct (HP-36 second review). */
  readonly observedConfinement: readonly string[];
  readonly fixtures: Record<string, Record<string, string>>;
  readonly graderFixtures: Record<string, Record<string, string>>;
  readonly checks: Record<string, string>;
  readonly judges: ReadonlyArray<{ readonly task: string; readonly criterion: string; readonly keySha256: string; readonly calibrationSha256: string | null }>;
  readonly taskSelection: readonly string[] | null;
}

/** One command check as it ran (a legacy grader or a criterion check). */
export interface CommandCheckView { readonly type: string; readonly status: string; readonly reason?: string; readonly confined?: boolean; readonly backend?: string }

function observedConfinement(checks: readonly CommandCheckView[]): string[] {
  const seen = checks.filter((check) => check.type === "script" || check.type === "tests").map((check) => `${check.backend ?? "none"}:${check.confined === true ? "confined"
    : check.reason === "grader-not-confined" ? "refused" : check.confined === false ? "unconfined" : "not-run"}`);
  return [...new Set(seen)].sort();
}

const taskChecksDigest = (task: EvalTask): string => sha256Hex(canonicalize({ graders: task.graders, criteria: task.criteria, outputs: task.outputs }));

/** The manifest of a run, built from the loaded suite and the calibrations the run actually relied on. */
export function gradingManifest(input: { workspace: string; loaded: LoadedSuite; tasks: readonly EvalTask[]; provider: TrialProviderSelection;
  allowUnconfined: boolean; taskSelection: readonly string[] | null; calibrations: ReadonlyMap<string, CalibrationLookup>; commandChecks: readonly CommandCheckView[] }): GradingManifest {
  const judges = input.tasks.flatMap((task) => task.criteria.flatMap((criterion) => criterion.checks.flatMap((check) => {
    if (check.type !== "llm_judge") return [];
    const labels = input.loaded.labelSets.get(check.labels)!;
    const snapshot = { ...labels, sha256: sha256Hex(labels.bytes) };
    const key = judgeKey(input.provider, check, snapshot.sha256);
    const found = input.calibrations.get(canonicalize(key)) ?? findCalibration(input.workspace, key, snapshot);
    return [{ task: task.id, criterion: criterion.id, keySha256: sha256Hex(canonicalize(key)), calibrationSha256: found.status === "calibrated" ? found.recordSha256 : null }];
  })));
  return { schema: "amc.eval-grading/v1", evaluatorDigest: evaluatorDigest(), graderMode: input.allowUnconfined ? "unsafe-unconfined-allowed" : "confined-or-refused",
    observedConfinement: observedConfinement(input.commandChecks),
    fixtures: fixtureManifest(input.loaded, "fixtures"), graderFixtures: fixtureManifest(input.loaded, "graderFixtures"),
    checks: Object.fromEntries(input.tasks.map((task) => [task.id, taskChecksDigest(task)])), judges,
    taskSelection: input.taskSelection === null ? null : [...input.taskSelection].sort() };
}

/** The fields in which two manifests differ; `grading-conditions-unknown` when either is missing. */
export function gradingDifferences(a: GradingManifest | undefined, b: GradingManifest | undefined): string[] {
  if (a === undefined || b === undefined) return ["grading-conditions-unknown"];
  const fields = ["schema", "evaluatorDigest", "graderMode", "observedConfinement", "fixtures", "graderFixtures", "checks", "judges", "taskSelection"] as const;
  return fields.filter((field) => canonicalize(a[field] ?? null) !== canonicalize(b[field] ?? null));
}
