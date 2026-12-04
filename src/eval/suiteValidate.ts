/**
 * HL-14: `amc eval suite validate`, a lint over a suite's own answers. Per task it grades two states with the
 * evaluator's own check functions (runCheck), in a scratch folder outside the workspace:
 *
 * - bare: the fixture alone and an empty final text (an attempt that says nothing). A task whose runnable required
 *   checks all pass here "passes without work".
 * - reference: the fixture with the task's `referenceSolution` folder laid over it, and its `finalText`. Every runnable
 *   required check must pass. A task with no reference solution is checked on the bare state only.
 *
 * Checks that need a session (`evidence`) or a calibrated judge session (`llm_judge`) are not checked and do not block.
 * A required command check the sandbox refused leaves the task unvalidated. A task left with no runnable required check
 * cannot be validated. Only required checks decide. Nothing is written to the workspace: no ledger row, no results
 * file, no kept input.
 */
import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runCheck } from "./evaluator.js";
import { writeSnapshot } from "./suiteGraders.js";
import type { CheckStatus } from "./evaluatorChecks.js";
import type { FixtureFile, LoadedSuite } from "./suiteLoader.js";
import type { EvalCheck, EvalTask } from "./suiteSchema.js";

interface CheckOutcome { readonly criterion: string; readonly index: number; readonly type: string; readonly status: CheckStatus; readonly reason: string; readonly detail: string }
interface NotChecked { readonly criterion: string; readonly index: number; readonly type: string; readonly why: string }
interface TaskValidation {
  readonly taskId: string;
  readonly status: "holds" | "fails" | "cannot-be-validated";
  readonly reasons: readonly string[];
  readonly bare: readonly CheckOutcome[];
  readonly reference: readonly CheckOutcome[];
  /** Whether the reference state was graded, or the task names no reference solution. */
  readonly referenceState: "graded" | "not provided";
  readonly notChecked: readonly NotChecked[];
}
export interface SuiteValidation { readonly suiteId: string; readonly ok: boolean; readonly tasks: readonly TaskValidation[] }

interface RequiredCheck { readonly criterion: string; readonly index: number; readonly check: EvalCheck }

const NEEDS_SESSION: Readonly<Record<string, string>> = Object.freeze({ evidence: "needs the attempt's session rows", llm_judge: "needs a calibrated judge session" });
const REFUSED = "the sandbox refused the command (pass --unsafe-unconfined-graders to run it unconfined)";

/** The task's graders (required, as `grader-<n>`) and the checks of its required, non-advisory criteria. */
function requiredChecks(task: EvalTask): RequiredCheck[] {
  const graders = task.graders.map((check, index) => ({ criterion: `grader-${index + 1}`, index: 0, check: check as EvalCheck }));
  const named = task.criteria.filter((criterion) => criterion.required !== false && !criterion.checks.every((check) => check.type === "llm_judge"))
    .flatMap((criterion) => criterion.checks.map((check, index) => ({ criterion: criterion.id, index, check })));
  return [...graders, ...named];
}

/** Grades the checks against one state: the fixture, an overlay and a final text, in a scratch folder removed afterwards. */
async function gradeState(loaded: LoadedSuite, task: EvalTask, checks: readonly RequiredCheck[], overlay: readonly FixtureFile[], finalText: string | null,
  options: ValidateOptions): Promise<CheckOutcome[]> {
  const attemptDir = mkdtempSync(join(tmpdir(), "amc-eval-validate-"));
  try {
    writeSnapshot(attemptDir, loaded.fixtures.get(task.id) ?? []);
    writeSnapshot(attemptDir, overlay);
    const made = statSync(attemptDir, { bigint: true });
    const ctx = { workspace: options.workspace, loaded, task, provider: { providerId: "stub" }, allowUnconfined: options.allowUnconfined, label: `${loaded.suite.suiteId}:${task.id}:validate`,
      evidence: { workspace: options.workspace, sessionId: null, attemptDir, rows: [], finalText, finalTextRef: null, attemptRoot: { dev: made.dev, ino: made.ino } } };
    const out: CheckOutcome[] = [];
    for (const { criterion, index, check } of checks) {
      const result = await runCheck(check, ctx);
      out.push({ criterion, index, type: check.type, status: result.status, reason: result.reason, detail: result.detail });
    }
    return out;
  } finally {
    rmSync(attemptDir, { recursive: true, force: true });
  }
}

const name = (check: Pick<CheckOutcome, "criterion" | "index" | "type">): string => `${check.criterion}#${check.index} ${check.type}`;

async function validateTask(loaded: LoadedSuite, task: EvalTask, options: ValidateOptions): Promise<TaskValidation> {
  const required = requiredChecks(task);
  // Listed for every criterion, advisory and optional ones too, so the reader sees each check validate did not run.
  const notChecked: NotChecked[] = task.criteria.flatMap((criterion) => criterion.checks.map((check, index) => ({ criterion: criterion.id, index, check })))
    .filter(({ check }) => NEEDS_SESSION[check.type] !== undefined).map(({ criterion, index, check }) => ({ criterion, index, type: check.type, why: NEEDS_SESSION[check.type]! }));
  const gradable = required.filter(({ check }) => NEEDS_SESSION[check.type] === undefined);
  const reference = loaded.referenceSolutions.get(task.id);
  const bareAll = await gradeState(loaded, task, gradable, [], "", options);
  const refAll = task.referenceSolution === undefined ? [] : await gradeState(loaded, task, gradable, reference ?? [], task.referenceSolution.finalText ?? null, options);
  // A command the sandbox refused graded nothing: it is listed as not checked, never as a pass or a fail, and the task is not validated.
  const refused = new Set([...bareAll, ...refAll].filter((check) => check.reason === "grader-not-confined").map(name));
  for (const check of bareAll) if (refused.has(name(check))) notChecked.push({ criterion: check.criterion, index: check.index, type: check.type, why: REFUSED });
  const bare = bareAll.filter((check) => !refused.has(name(check))), ref = refAll.filter((check) => !refused.has(name(check)));
  const fails: string[] = [], cannot: string[] = [];
  if (bare.length > 0 && bare.every((check) => check.status === "pass")) fails.push(`passes without work: every runnable required check passes on the fixture alone`);
  for (const check of bareAll) if (refused.has(name(check))) cannot.push(`${name(check)} could not run: ${REFUSED}`);
  if (task.referenceSolution !== undefined) for (const check of ref) if (check.status !== "pass") fails.push(`reference: ${name(check)} ${check.status}: ${check.detail}`);
  if (bare.length === 0) cannot.push("no runnable required check (evidence and judge checks need a session; a refused command ran nothing)");
  const status = fails.length > 0 ? "fails" : cannot.length > 0 ? "cannot-be-validated" : "holds";
  return { taskId: task.id, status, reasons: [...fails, ...cannot], bare, reference: ref, referenceState: task.referenceSolution === undefined ? "not provided" : "graded", notChecked };
}

export interface ValidateOptions { readonly workspace: string; readonly allowUnconfined: boolean }

export async function validateSuite(loaded: LoadedSuite, options: ValidateOptions): Promise<SuiteValidation> {
  const tasks: TaskValidation[] = [];
  for (const task of loaded.suite.tasks) tasks.push(await validateTask(loaded, task, options));
  return { suiteId: loaded.suite.suiteId, ok: tasks.every((task) => task.status === "holds"), tasks };
}
