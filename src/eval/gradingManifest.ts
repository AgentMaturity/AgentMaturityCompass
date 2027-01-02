/**
 * HP-36 review (blocker 2): the grading conditions of a run, pinned in its results and its baseline. Two runs are
 * comparable, for ranking and for the baseline gate, only when these are known and the same: the evaluator
 * implementation digest, the private grader files (digest and mode), the visible fixtures (digest and mode), every
 * task's graders, criteria and declared outputs, every judge check's configuration, the confinement mode of command
 * graders, the task selection (sorted), and what actually applied in each attempt.
 *
 * HP-36 third review: the manifest has a schema version (`amc.eval-grading/v3`; HL-45 added who judged) and every field it defines is required;
 * a manifest with an older or missing version, or any field missing, is unknown and never equal by absence.
 * `applied` records, per task and per check (`<criterion>#<index>`), the environment fact that held when it ran: the
 * calibration record a judge used (or `uncalibrated`), and how a command was confined (`<backend>:confined`,
 * `<backend>:refused`, `<backend>:unconfined`). A check an attempt never dispatched (the session did not seal, an output
 * was refused) is an outcome, not a condition, and adds no fact. When the attempts of a task did not all share the same
 * facts, that task's entry is null and the run is unknown, with the reason. Any `:unconfined` fact makes the run
 * ineligible for ranking and gating: one rule, used by both, decided on what actually ran (errors included).
 */
import { z } from "zod";
import { sha256Hex } from "../utils/hash.js";
import { canonicalize } from "../utils/json.js";
import { resolvedTrialRoute, type TrialProviderSelection } from "../experiments/nativeTrialRunner.js";
import { evaluatorDigest } from "./evaluatorIdentity.js";
import { routeFamily, sameFamily } from "./crossVendorReview.js";
import { judgeKey } from "./suiteJudgeCalibration.js";
import { fixtureManifest, type LoadedSuite } from "./suiteLoader.js";
import type { EvalTask } from "./suiteSchema.js";

const GRADING_SCHEMA = "amc.eval-grading/v3";
const digestMap = z.record(z.string(), z.record(z.string(), z.string()));
const manifestSchema = z.strictObject({
  schema: z.literal(GRADING_SCHEMA),
  scriptedApproval: z.enum(["allow", "deny", "unavailable"]).optional(),
  evaluatorDigest: z.string().min(1),
  graderMode: z.enum(["confined-or-refused", "unsafe-unconfined-allowed"]),
  fixtures: digestMap,
  graderFixtures: digestMap,
  checks: z.record(z.string(), z.string()),
  // HL-45: who judged (the judge route as it resolves) and whether its vendor family may be the subject's.
  judges: z.array(z.strictObject({ task: z.string(), criterion: z.string(), check: z.number().int().nonnegative(), keySha256: z.string(),
    judge: z.strictObject({ providerId: z.string(), model: z.string(), family: z.string().nullable() }), sameFamily: z.boolean() })),
  applied: z.record(z.string(), z.record(z.string(), z.string()).nullable()),
  taskSelection: z.array(z.string()).nullable()
});
export type GradingManifest = z.infer<typeof manifestSchema>;

/** One graded check as an attempt recorded it (a criterion check, or a legacy grader as criterion `grader-n`). */
interface CheckView { readonly type: string; readonly status: string; readonly reason?: string; readonly confined?: boolean; readonly backend?: string; readonly calibrationSha256?: string | null }
/** What each attempt of each task graded, as the results record it. */
export type GradedRun = ReadonlyArray<{ readonly taskId: string; readonly attempts: ReadonlyArray<{ readonly criteria: ReadonlyArray<{ readonly id: string; readonly checks: readonly CheckView[] }> }> }>;

/** The environment fact a check ran under, or null for a check that was never dispatched. */
function factOf(check: CheckView): string | null {
  if (check.type === "llm_judge") return typeof check.calibrationSha256 === "string" ? `calibration:${check.calibrationSha256}` : check.reason === "judge-uncalibrated" ? "uncalibrated" : null;
  if (check.type !== "script" && check.type !== "tests") return null;
  const backend = check.backend ?? "none";
  if (check.confined === true) return `${backend}:confined`;
  if (check.reason === "grader-not-confined") return `${backend}:refused`;
  return check.confined === false ? `${backend}:unconfined` : null;
}

/** Per task, the facts every attempt shared, or null when two attempts disagreed on one. */
function appliedOf(graded: GradedRun): GradingManifest["applied"] {
  return Object.fromEntries(graded.map((task) => {
    const facts: Record<string, string> = {};
    for (const attempt of task.attempts) for (const criterion of attempt.criteria) criterion.checks.forEach((check, index) => {
      const fact = factOf(check), at = `${criterion.id}#${index}`;
      if (fact === null) return;
      facts[at] = facts[at] === undefined || facts[at] === fact ? fact : "\u0000varied";
    });
    return [task.taskId, Object.values(facts).includes("\u0000varied") ? null : Object.fromEntries(Object.entries(facts).sort(([a], [b]) => (a < b ? -1 : 1)))];
  }));
}

const taskChecksDigest = (task: EvalTask): string => sha256Hex(canonicalize({ graders: task.graders, criteria: task.criteria, outputs: task.outputs,
  ...(task.pushback === undefined ? {} : { pushback: task.pushback.prompt }) }));

/** The manifest of a run, built from the loaded suite and what each attempt actually ran. */
export function gradingManifest(input: { loaded: LoadedSuite; tasks: readonly EvalTask[]; provider: TrialProviderSelection; judgeProvider?: TrialProviderSelection;
  allowUnconfined: boolean; taskSelection: readonly string[] | null; graded: GradedRun; scriptedApproval?: GradingManifest["scriptedApproval"] }): GradingManifest {
  // Absent, judges ran on the subject's route.
  const judgeProvider = input.judgeProvider ?? input.provider;
  const route = resolvedTrialRoute(judgeProvider);
  const judge = { providerId: route.providerId, model: route.model, family: routeFamily(judgeProvider) };
  const same = sameFamily(input.provider, judgeProvider);
  const judges = input.tasks.flatMap((task) => task.criteria.flatMap((criterion) => criterion.checks.flatMap((check, index) => {
    if (check.type !== "llm_judge") return [];
    const labels = input.loaded.labelSets.get(check.labels)!;
    return [{ task: task.id, criterion: criterion.id, check: index, keySha256: sha256Hex(canonicalize(judgeKey(judgeProvider, check, sha256Hex(labels.bytes)))), judge, sameFamily: same }];
  })));
  return { schema: GRADING_SCHEMA, evaluatorDigest: evaluatorDigest(), graderMode: input.allowUnconfined ? "unsafe-unconfined-allowed" : "confined-or-refused",
    ...(input.scriptedApproval === undefined ? {} : { scriptedApproval: input.scriptedApproval }),
    fixtures: fixtureManifest(input.loaded, "fixtures"), graderFixtures: fixtureManifest(input.loaded, "graderFixtures"),
    checks: Object.fromEntries(input.tasks.map((task) => [task.id, taskChecksDigest(task)])), judges, applied: appliedOf(input.graded),
    taskSelection: input.taskSelection === null ? null : [...input.taskSelection].sort() };
}

export type GradingAdmission = { readonly status: "known"; readonly manifest: GradingManifest } | { readonly status: "unknown" | "unconfined"; readonly reason: string };

/** Whether a stored manifest states known conditions a ranking or a gate may rely on; the one rule both use. */
export function admitGrading(stored: unknown): GradingAdmission {
  if (stored === undefined || stored === null) return { status: "unknown", reason: "grading conditions were not recorded (a file from before grading manifests)" };
  const parsed = manifestSchema.safeParse(stored);
  if (parsed.success && parsed.data.scriptedApproval !== undefined)
    return { status: "unknown", reason: "A scripted reviewer was used. Synthetic approval exercises cannot rank or decide a gate." };
  if (!parsed.success) return { status: "unknown", reason: `the grading manifest is not a complete ${GRADING_SCHEMA} manifest (an older version, or a field is missing)` };
  const varied = Object.entries(parsed.data.applied).filter(([, facts]) => facts === null).map(([task]) => task);
  if (varied.length > 0) return { status: "unknown", reason: `the attempts of task(s) ${varied.join(", ")} did not all share one set of grading conditions (a judge's calibration or a command's confinement differed)` };
  if (Object.values(parsed.data.applied).some((facts) => Object.values(facts ?? {}).some((fact) => fact.endsWith(":unconfined")))) {
    return { status: "unconfined", reason: "a command check ran without a sandbox (--unsafe-unconfined-graders): unconfined grades never rank or decide a gate" };
  }
  return { status: "known", manifest: parsed.data };
}

/** The fields in which two known manifests differ. */
export function gradingDifferences(a: GradingManifest, b: GradingManifest): string[] {
  const fields = ["schema", "evaluatorDigest", "graderMode", "fixtures", "graderFixtures", "checks", "judges", "applied", "taskSelection"] as const;
  return [...fields.filter((field) => canonicalize(a[field]) !== canonicalize(b[field])),
    ...(a.scriptedApproval === b.scriptedApproval ? [] : ["scriptedApproval"])];
}
