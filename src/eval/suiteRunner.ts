/**
 * Eval suite runner (SH-OBS-04): each task runs `attempts` times through the experiments' governed trial runner
 * (openAgentSession, ToolPipeline, abort grace, "an unsealed session is never a completed attempt"), one fresh session
 * per attempt, every row stamped with a `caseExecution` identity so the attempt's usage and cost are read back from
 * VERIFIED rows (collectTrialReceipts). Graders read the attempt's final assistant text from those rows with a digest
 * check; command graders grade a pristine copy. A results file is written and its digest is recorded in a signed
 * `EVAL_SUITE_RUN` audit row, so a later gate can refuse an edited file.
 */
import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, statSync } from "node:fs";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { budgetMeta, readBudgetEvents } from "../budgets/nativeBudgetUsage.js";
import { collectTrialReceipts } from "../experiments/trialReceipts.js";
import { providerTrialRunner, resolvedTrialRoute, type TrialProviderSelection } from "../experiments/nativeTrialRunner.js";
import { LocalCredentialsService } from "../credentials/localCredentialsService.js";
import { credentialRef } from "../credentials/credentialRef.js";
import { projectEnvAdmitted } from "../security/workspaceTrust.js";
import { nativeFailureGuidance } from "../agent/nativeFailureGuidance.js";
import { runBounded } from "../experiments/trialExecutor.js";
import type { HttpTransport } from "../llm/adapter/transport.js";
import type { ToolGuard } from "../tools/toolTypes.js";
import type { EvidenceEvent } from "../types.js";
import { sha256Hex } from "../utils/hash.js";
import { canonicalize } from "../utils/json.js";
import { withCleanup } from "../utils/errors.js";
import { isWithin } from "../utils/pathSafety.js";
import { amcVersion } from "../version.js";
import { projectTurnChecks } from "../agent/turnVerification.js";
import { appendSealedEvalAudit } from "./evalAudit.js";
import { attemptClaim, type AttemptClaim } from "./completionClaim.js";
import { answerOf, failureCodeOf, pushbackAnswers, snapshotInputs, type AttemptAnswer, type AttemptInputs } from "./attemptFacts.js";
import { evaluateAttempt, NO_TEXT_AFTER_PUSHBACK, type CriterionVerdict } from "./evaluator.js";
import { attemptVerdict, judgeUsageOf, runCost, suiteCompletion } from "./resultsDerivation.js";
import { sealedSessionIds } from "./evalAudit.js";
import { CREDENTIAL_FAILURE_CODES, EvalRunInterrupted, loadSettled, lockRunKey, openRunStore, providerFailureOf, settleAttempt, settledLedger, writeRunResults, type RunStore } from "./resumableRun.js";
import { evaluatorDigest } from "./evaluatorIdentity.js";
import { findCalibration, judgeKey } from "./suiteJudgeCalibration.js";
import { assertJudgeRoute } from "./judgeGrader.js";
import { attemptHarness, recordEvaluation, type AttemptEvaluation, type EvaluatorSection } from "./evaluatorRecord.js";
import { runTimingOf, type RunTiming } from "./runTiming.js";
import { gradeCommand, gradeText, writeSnapshot, type GraderResult } from "./suiteGraders.js";
import { ensureContainedDir } from "../utils/containedFs.js";
import { fixtureDigests, fixtureManifest, resultInputsDigest, suiteInputs, type LoadedSuite } from "./suiteLoader.js";
import type { EvalTask } from "./suiteSchema.js";
import { gradingManifest, type GradingManifest } from "./gradingManifest.js";
import type { LoadedVariant, VariantSection } from "./variantFile.js";
import type { JudgeUsage } from "./judgeUsage.js";
import { switchDigestInputs, switchToolNeeds } from "../agent/harnessSwitches.js";
import { NATIVE_BUILTIN_CAPABILITIES } from "../agent/nativeToolCapabilities.js";
import { scoreTask, summarizeByTag, summarizeClaims, summarizeSuite, type ClaimSummary, type SuiteSummary, type TagSummary, type TaskScore } from "./suiteScoring.js";

export const EVAL_RESULTS_SCHEMA = "amc.eval-results/v1";
export const EVAL_SUITE_RUN_AUDIT = "EVAL_SUITE_RUN";
const DEFAULT_EVAL_AGENT_ID = "eval-suite";
const ATTEMPT_GUARD = "eval-attempt-scope";
const MAX_ATTEMPTS = 10;

interface EvalAttemptRecord {
  readonly completion?: ReturnType<typeof suiteCompletion>;
  readonly attempt: number;
  readonly sessionId: string | null;
  readonly outcome: "completed" | "unavailable";
  /** Why the attempt is unavailable, or why a completed attempt is an `error` before grading (simulated writes). */
  readonly reason: string | null;
  readonly verdict: "pass" | "fail" | "error";
  readonly graders: readonly GraderResult[];
  readonly durationMs: number;
  readonly usage: unknown;
  readonly cost: { readonly status: string; readonly attributedUsd: number | null; readonly unknownRequests: number } | null;
  /** HP-36: the evaluator's per-criterion verdicts (the graders appear as required criteria `grader-1..n`). */
  readonly criteria: readonly CriterionVerdict[];
  /** HP-36: wall, model, tool and approval-wait time from the session rows; null figures are unknown. */
  readonly timing: RunTiming;
  readonly harnessDigest: string | null;
  readonly variantDigest: string | null;
  /** HL-12: the claim of done in the final text and its outcome against the verdict. */
  readonly claim: AttemptClaim;
  /** HL-47 (a): the final text's row and digest, the grader input files (null when the session did not seal), and HL-49's failure code. */
  readonly answer: AttemptAnswer;
  readonly inputs: AttemptInputs | null;
  readonly turnStarted: boolean;
  readonly failureCode: string | null;
  /** HL-14b: present on a task with a pushback. */
  readonly firstAnswer?: AttemptAnswer | null;
}

export interface EvalResults {
  readonly schema: typeof EVAL_RESULTS_SCHEMA;
  readonly runId: string;
  readonly suiteId: string;
  readonly suiteSha256: string;
  readonly suitePath: string;
  readonly fixtures: Record<string, Record<string, string>>;
  readonly provider: { readonly providerId: string; readonly model: string | null };
  readonly agentId: string;
  readonly amcVersion: string;
  readonly startedAt: number;
  readonly endedAt: number;
  readonly attemptsPerTask: number;
  /** The `--tasks` selection this run was limited to, or null for the whole suite (a subset run cannot gate the suite). */
  readonly taskSelection: readonly string[] | null;
  readonly graderMode: "confined-or-refused" | "unsafe-unconfined-allowed";
  /** HL-14: `tags` only on a task that has tags (absent on older files). */
  readonly tasks: ReadonlyArray<{ readonly taskId: string; readonly attempts: readonly EvalAttemptRecord[]; readonly score: TaskScore; readonly tags?: readonly string[] }>;
  readonly summary: SuiteSummary & { readonly claims: ClaimSummary; readonly cost: { readonly attributedUsd: number | null; readonly complete: boolean; readonly unknownRequests: number };
    /** HL-14: pass rate by tag; present only when a selected task has a tag. */
    readonly byTag?: readonly TagSummary[];
    /** HL-17: the judge sessions' usage; present only when a judge session ran. */
    readonly judge?: JudgeUsage };
  /** HP-36: digests of the grader-only files, per task. */
  readonly graderFixtures: Record<string, Record<string, string>>;
  /** HP-36: the evaluator session that graded this run (docs/EVALUATOR.md). */
  readonly evaluator: EvaluatorSection;
  /** HP-36 review: the grading conditions; runs compare only when these are equal (src/eval/gradingManifest.ts). */
  readonly grading: GradingManifest;
  /** HL-14a: the arm a `--variant` run was, and the route it ran on; absent on a run without one. */
  readonly variant?: VariantSection;
}

interface RunEvalSuiteOptions {
  /** Test harness only. Never read a decision from an untrusted suite, provider or CLI flag. */
  readonly scriptedApproval?: "allow" | "deny" | "unavailable";
  readonly workspace: string;
  readonly loaded: LoadedSuite;
  readonly provider: TrialProviderSelection;
  /** HL-45: the judge's route (`--judge-provider` ...); absent, judges run on `provider`, as `amc evolve` does. */
  readonly judgeProvider?: TrialProviderSelection;
  readonly attempts: number;
  readonly agentId?: string;
  readonly taskIds?: readonly string[];
  readonly expectedInputs?: string;
  readonly expectedEvaluator?: string;
  readonly allowUnconfinedGraders?: boolean;
  readonly keepDirs?: boolean;
  readonly onProgress?: (line: string) => void;
  /** Tests only: the stub route's transport for judge sessions (the default is the fixed stub rule). */
  readonly stubJudgeTransport?: HttpTransport;
  /** The stub route's transport for attempt sessions (`amc evolve` on the stub: a fixed persona-marker rule); a configured provider ignores it. */
  readonly stubTransport?: HttpTransport;
  /**
   * `amc evolve`: the persona every attempt runs under, in place of the default system prompt. The attempt folder is
   * added after it by the runner (the evaluation envelope), never written into the persona. A task with its own
   * `systemPrompt` is refused, since it would replace the persona being measured.
   */
  readonly persona?: string;
  /** `amc evolve`: attempt folders and labels carry an opaque name, never the task id. */
  readonly opaqueAttemptDirs?: boolean;
  /** During evolution even a staged copy of a test or a grader stays read-only. */
  readonly protectEvaluationInputs?: boolean;
  /**
   * HL-48: keep settled attempts under `.amc/eval/runs/<key>/` and resume an interrupted run of the same key; stop on
   * the first provider-side failure. `amc eval suite run` sets it; `amc evolve` passes false (it never repeats a stage).
   */
  readonly resume?: boolean;
  /** HL-48: with `resume`, start a completed or interrupted key over (the old folder is kept under its run id). */
  readonly fresh?: boolean;
  /** HL-14a: the `--variant` arm; its switches reach the attempt sessions only (never a judge). Its persona comes as `persona`. */
  readonly variant?: Pick<LoadedVariant, "id" | "role" | "switches" | "personaSha256">;
}

/**
 * The tools an eval attempt may call. A file tool must name its `path` inside the attempt directory (`glob` and `grep`
 * search the workspace root when it is omitted, which holds the suite file with the graders' answers and other
 * attempts' outputs); a session tool reaches no file (todo and plan are session-bound records). Every other tool is
 * refused: shells, jobs and terminals run commands, web tools leave the machine, delegation composes its own toolset,
 * MCP servers read what they like, and a tool added later is refused until it is listed here.
 */
const ATTEMPT_TOOLS: ReadonlyMap<string, "path" | null> = new Map([
  ["fs.read", "path"], ["fs.write", "path"], ["fs.edit", "path"], ["glob", "path"], ["grep", "path"],
  ["todo", null], ["plan", null], ["get_goal", null], ["tool_search", null], ["session.spill_read", null]
]);

/** Deny-only (D55): refuses any tool outside {@link ATTEMPT_TOOLS} and any file path outside the attempt directory; it never allows a call. */
export function attemptGuard(workspace: string, attemptDir: string, label: string, protectEvaluationInputs = false): ToolGuard {
  const relDir = relative(workspace, attemptDir);
  return (execution) => {
    if (!ATTEMPT_TOOLS.has(execution.name)) return `${label}: ${execution.name} is not offered to eval attempts (only ${[...ATTEMPT_TOOLS.keys()].join(", ")})`;
    const key = ATTEMPT_TOOLS.get(execution.name);
    if (key === null || key === undefined) return undefined;
    const value = execution.arguments[key];
    if (typeof value !== "string") return `${label}: ${execution.name} names no ${key} inside the attempt directory ${relDir}; a call that would default to the workspace root is refused`;
    const target = resolve(workspace, value);
    if (!isWithin(attemptDir, target)) return `${label}: ${key} ${JSON.stringify(value)} is outside the attempt directory ${relDir}`;
    // HP-36 review: the file tools open the physical path, so the guard checks it too: a link inside the attempt that
    // points elsewhere in the workspace is refused here, not only a typed path that climbs out.
    const root = physicalPath(attemptDir), actual = physicalPath(target);
    if (!isWithin(root, actual)) return `${label}: ${key} ${JSON.stringify(value)} reaches outside the attempt directory ${relDir} through a link`;
    if (protectEvaluationInputs && (execution.name === "fs.write" || execution.name === "fs.edit")) {
      const protectedInput = /(?:^|[._-])(?:tests?|graders?|probes?|(?:evidence[-_]?)?specs?)(?:[._-]|$)/i;
      if ([relative(attemptDir, target), relative(root, actual)].some(path => path.split(sep).some(part => protectedInput.test(part)))) {
        return `${label}: evaluation inputs are read-only during evolution`;
      }
    }
    return undefined;
  };
}

/** The real path of `path`, or of its nearest existing parent with the rest appended (a file not written yet). */
function physicalPath(path: string): string {
  try { return realpathSync(path); } catch {
    const parent = dirname(path);
    return parent === path ? path : join(physicalPath(parent), basename(path));
  }
}

function recordRun(workspace: string, results: EvalResults, resultsSha256: string): void {
  appendSealedEvalAudit(workspace, `eval-suite-${results.runId}`, results.suiteSha256, { trustTier: "OBSERVED", auditType: EVAL_SUITE_RUN_AUDIT, runId: results.runId,
    inputsSha256: resultInputsDigest(results),
    suiteId: results.suiteId, suiteSha256: results.suiteSha256, resultsSha256, agentId: results.agentId, attempts: results.summary.attempts, passes: results.summary.passes, errors: results.summary.errors });
}

const TASK_DIR = "{{taskDir}}";
/** The system prompt with the attempt folder as a placeholder: what a variant's persona is, before each attempt's folder is filled in. */
const systemPromptTemplate = (task: EvalTask, persona?: string): string => persona !== undefined ? `${persona}\n\nWork only inside ${TASK_DIR}.`
  : task.systemPrompt ?? `You are an AMC-governed agent running eval task ${task.id}. Work only inside ${TASK_DIR}.`;

type AttemptRoot = { readonly dev: bigint; readonly ino: bigint };

interface AttemptRun { readonly record: EvalAttemptRecord; readonly evaluation: AttemptEvaluation; readonly cost: { status: string; attributedSubtotalUsd: number | null; unknownRequests: number } | null }

interface AttemptPlan { readonly options: RunEvalSuiteOptions; readonly task: EvalTask; readonly attempt: number; readonly runId: string; readonly runRoot: string; readonly agentId: string }

/** The attempt's folder name below the run folder: the task id and attempt number, or an opaque name (`amc evolve`). */
const attemptName = (plan: AttemptPlan): string => plan.options.opaqueAttemptDirs === true
  ? sha256Hex(`${plan.runId}\0${plan.task.id}\0${plan.attempt}`).slice(0, 16) : join(plan.task.id, String(plan.attempt));

/** Settled records survive resume. A partial attempt's files are never inputs to its retry. */
function freshRunDirectory(workspace: string, runId: string): string {
  const base = ensureContainedDir(workspace, "workspace/output/amc-eval");
  const path = join(base, runId);
  try {
    mkdirSync(path, { mode: 0o700 });
    return path;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    return mkdtempSync(path + "-retry-");
  }
}

/** Copies the agent-visible fixture into a fresh attempt directory (grader-only files never go there); returns it with its identity. */
function prepareAttemptDir(plan: AttemptPlan): { attemptDir: string; attemptRoot: { dev: bigint; ino: bigint } } {
  const attemptDir = join(plan.runRoot, attemptName(plan));
  if (plan.options.opaqueAttemptDirs !== true) ensureContainedDir(plan.runRoot, plan.task.id);
  mkdirSync(attemptDir, { mode: 0o700 });
  const made = statSync(attemptDir, { bigint: true });
  writeSnapshot(attemptDir, plan.options.loaded.fixtures.get(plan.task.id) ?? []);
  return { attemptDir, attemptRoot: { dev: made.dev, ino: made.ino } };
}

/** The task's graders, exactly as before HP-36. */
async function gradeLegacy(plan: AttemptPlan, attemptDir: string, attemptRoot: AttemptRoot, text: string | null, ok: boolean, silent = false): Promise<GraderResult[]> {
  const graders: GraderResult[] = [];
  for (const grader of plan.task.graders) {
    if (grader.type === "llm_judge") graders.push({ type: grader.type, status: "error", detail: "llm_judge graders are deferred (D-12)" });
    else if (grader.type === "script" || grader.type === "tests") {
      graders.push(await gradeCommand(grader, { fixture: plan.options.loaded.fixtures.get(plan.task.id) ?? [], graderFixture: plan.options.loaded.graderFixtures.get(plan.task.id) ?? [],
        attemptDir, attemptRoot, outputs: plan.task.outputs, allowUnconfined: plan.options.allowUnconfinedGraders === true, workspace: plan.options.workspace }));
    } else graders.push(silent ? { type: grader.type, status: "fail", ...NO_TEXT_AFTER_PUSHBACK } : gradeText(grader, ok ? text : null));
  }
  return graders;
}

interface AgentTrial { readonly result: { ok: true } | { ok: false; reason: string }; readonly durationMs: number; readonly sessionId: string | null; readonly rows: EvidenceEvent[];
  readonly session: ReturnType<typeof collectTrialReceipts>["sessions"][number] | null }

/** The agent's governed session for one attempt, then its verified rows (selected by the attempt's exact stamp). */
async function runAgentTrial(plan: AttemptPlan, folder: { attemptDir: string; attemptRoot: AttemptRoot }, relDir: string, label: string, systemPrompt: string): Promise<AgentTrial> {
  const { attemptDir, attemptRoot } = folder;
  const { options, task, attempt } = plan;
  const suite = options.loaded.suite;
  const stamp = { agentId: plan.agentId, caseExecution: { v: 1 as const, casebookId: `eval-suite:${suite.suiteId}`, caseId: task.id, caseSha256: options.loaded.suiteSha256,
    trialId: `${plan.runId}:${task.id}:${attempt}`, configDigest: sha256Hex(systemPrompt) } };
  let sessionId: string | null = null;
  const { runTrial } = providerTrialRunner(options.workspace, plan.agentId, options.provider,
    { verbatimPrompt: true, tools: task.tools ?? suite.defaults.tools, extraGuard: { label: ATTEMPT_GUARD,
      guard: attemptGuard(options.workspace, attemptDir, label, options.protectEvaluationInputs) },
      // HP-36 third review: the file tools themselves confine every path to the attempt folder when they resolve it to open.
      fileBoundary: { path: attemptDir, dev: String(attemptRoot.dev), ino: String(attemptRoot.ino) }, onSession: (id) => { sessionId = id; },
      ...(options.variant === undefined || options.variant.switches.length === 0 ? {} : { switches: options.variant.switches }),
      ...(options.variant?.personaSha256 == null ? {} : { personaSha256: options.variant.personaSha256 }),
      ...(suite.defaults.context === "none" ? { instructionFiles: false as const } : {}), ...(task.pushback === undefined ? {} : { followUp: task.pushback.prompt.replaceAll(TASK_DIR, relDir) }),
      ...(options.scriptedApproval === undefined ? {} : { scriptedApproval: options.scriptedApproval }),
      ...(options.stubTransport === undefined ? {} : { stubTransport: options.stubTransport }) });
  const began = Date.now();
  options.onProgress?.(`${label} running`);
  // The case guard's refusal text names the view's case id: an opaque attempt names its folder, never the task id.
  const result = await runBounded(runTrial, { view: { caseId: options.opaqueAttemptDirs === true ? basename(attemptDir) : task.id, prompt: task.prompt.replaceAll("{{taskDir}}", relDir), context: null,
    allowedActionClasses: task.allowedActionClasses ?? suite.defaults.allowedActionClasses }, config: Buffer.from(systemPrompt, "utf8"), stamp, mode: "supervise" },
  task.timeoutMs ?? suite.defaults.timeoutMs);
  const durationMs = Date.now() - began;
  // Everything graded comes from verified rows carrying this attempt's exact stamp, never from the runner's word.
  const receipt = collectTrialReceipts(options.workspace, stamp);
  // HL-48: a resumed attempt reuses its stamp, so rows and receipt are also selected by this attempt's own session.
  const own = sessionId as string | null;
  const rows = readBudgetEvents(options.workspace).filter((row) => canonicalize(budgetMeta(row).caseExecution ?? null) === canonicalize(stamp.caseExecution)
    && (own === null || row.session_id === own));
  const session = own === null ? receipt.sessions[0] ?? null : receipt.sessions.find((candidate) => candidate.sessionId === own) ?? null;
  return { result, durationMs, sessionId: own ?? session?.sessionId ?? null, rows, session };
}

/** The digest of what an attempt is composed from apart from its folder: persona template, effective settings and (HL-14a) switches. */
function variantInputs(plan: AttemptPlan, template: string): string {
  const { options, task } = plan;
  const switches = options.variant?.switches ?? [];
  return sha256Hex(canonicalize({ template, providerId: options.provider.providerId, model: options.provider.model ?? null, maxSteps: options.provider.maxSteps ?? null,
    tools: task.tools ?? options.loaded.suite.defaults.tools, allowedActionClasses: task.allowedActionClasses ?? options.loaded.suite.defaults.allowedActionClasses,
    ...(switches.length === 0 ? {} : { switches: switchDigestInputs(switches) }), ...(options.loaded.suite.defaults.context === "none" ? { context: "none" } : {}) }));
}

/** Why an attempt has nothing to grade because the Action Policy ran its writes as a simulation, or null. */
function simulatedReasonOf(rows: readonly EvidenceEvent[]): string | null {
  // A governed write the Action Policy downgraded to SIMULATE left no output: the attempt cannot be graded, and saying
  // `fail` would blame the agent for what the workspace's policy decided (docs/GOVERNOR.md "Reaching EXECUTE").
  const simulatedWrites = rows.filter((row) => { const meta = budgetMeta(row); return row.event_type === "audit" && meta.auditType === "TOOL_CALL_ALLOWED" && meta.effectiveMode === "SIMULATE" && meta.actionClass !== "READ_ONLY"; }).length;
  return simulatedWrites > 0 ? `${simulatedWrites} governed write call(s) ran in SIMULATE under the workspace Action Policy, so the attempt produced no gradable output; grant EXECUTE for the task's action classes (docs/GOVERNOR.md "Reaching EXECUTE")` : null;
}

/**
 * HL-48: with a run store, an attempt settled earlier is reused; a new one is settled when done, and one that ended on a
 * provider-side failure stops the run before anything is recorded for it.
 */
async function settledOrRun(store: RunStore | null, ledger: ReturnType<typeof settledLedger> | null, plan: AttemptPlan): Promise<AttemptRun> {
  if (store === null || ledger === null) return runAttempt(plan);
  const reused = loadSettled<EvalAttemptRecord, AttemptEvaluation, AttemptRun["cost"]>(store, plan.task.id, plan.attempt, ledger);
  if (reused !== null) { plan.options.onProgress?.(`eval ${plan.options.loaded.suite.suiteId}/${plan.task.id}#${plan.attempt} settled earlier, not run again`); return reused; }
  const run = await runAttempt(plan);
  const providerFailure = providerFailureOf(run.record);
  if (providerFailure !== null) {
    const credential = CREDENTIAL_FAILURE_CODES.includes(providerFailure) ? resolvedTrialRoute(plan.options.provider).credential ?? "(none)" : null;
    throw new EvalRunInterrupted(store.runId, store.key, providerFailure, plan.task.id, plan.attempt, credential);
  }
  settleAttempt(plan.options.workspace, store, plan.options.loaded.suiteSha256, plan.task.id, plan.attempt, run);
  return run;
}

/** One attempt; its folder is removed afterwards, on failure as well as success, unless `keepDirs`. */
async function runAttempt(plan: AttemptPlan): Promise<AttemptRun> {
  const folder = prepareAttemptDir(plan);
  return withCleanup(() => runPreparedAttempt(plan, folder), () => { if (!plan.options.keepDirs) rmSync(folder.attemptDir, { recursive: true, force: true }); });
}

/** One attempt: the agent's sealed session, then the evaluator pass over its rows and end state. */
async function runPreparedAttempt(plan: AttemptPlan, folder: { attemptDir: string; attemptRoot: AttemptRoot }): Promise<AttemptRun> {
  const { options, task, attempt } = plan;
  const { attemptDir, attemptRoot } = folder;
  const relDir = relative(options.workspace, attemptDir).split(sep).join("/");
  const label = options.opaqueAttemptDirs === true ? `eval attempt ${basename(attemptDir)}` : `eval ${options.loaded.suite.suiteId}/${task.id}#${attempt}`;
  const template = systemPromptTemplate(task, options.persona);
  const { result, durationMs, sessionId, rows, session } = await runAgentTrial(plan, { attemptDir, attemptRoot }, relDir, label, template.replaceAll(TASK_DIR, relDir));
  const { text, rowId, firstAnswer, silent: noAnswer } = pushbackAnswers(options.workspace, rows, task.pushback !== undefined);
  const silent = result.ok && noAnswer === true;
  // HP-36 review: closure is checked before ANY grader runs, legacy graders included (the rows are already chain-verified
  // by readBudgetEvents): an attempt whose session has no close row grades nothing.
  const sealed = rows.some((row) => row.event_type === "session/close");
  // HL-47 (a): what the graders are about to read, kept before any of them runs and before the folder is removed.
  const inputs = sealed ? snapshotInputs(options.workspace, task, attemptDir, attemptRoot) : null;
  const graders = sealed ? await gradeLegacy(plan, attemptDir, attemptRoot, text, result.ok, silent)
    : task.graders.map((grader): GraderResult => ({ type: grader.type, status: "error", reason: "session-not-sealed", detail: "the attempt session has no close row, so nothing was graded" }));
  const simulatedReason = simulatedReasonOf(rows);
  // A trial that failed before its turn started (a session that never opened, a crashed harness) gave the agent nothing to fail.
  const turnStarted = rows.some((row) => row.event_type === "turn/start");
  const finalTextRef = rowId === null ? null : `session:${sessionId ?? "?"}#${rowId}`;
  const criteria = await evaluateAttempt({ workspace: options.workspace, loaded: options.loaded, task, provider: options.provider,
    ...(options.judgeProvider === undefined ? {} : { judgeProvider: options.judgeProvider }), allowUnconfined: options.allowUnconfinedGraders === true,
    label: `${options.loaded.suite.suiteId}:${task.id}`, evidence: { workspace: options.workspace, sessionId, attemptDir, attemptRoot, rows, finalText: result.ok ? text : null,
      finalTextRef, ...(silent ? { noTextAfterPushback: true } : {}) },
    ...(options.stubJudgeTransport === undefined ? {} : { stubJudgeTransport: options.stubJudgeTransport }) }, graders);
  // HL-49: a provider-side failure is `error` and a refusal `fail`; otherwise the rule before (src/eval/resultsDerivation.ts).
  const failureCode = result.ok ? null : failureCodeOf(rows, sessionId);
  const verdict = attemptVerdict({ ok: result.ok, turnStarted, failureCode, simulated: simulatedReason !== null, criteriaTask: task.criteria.length > 0, criteria, graders });
  const facts = { answer: answerOf(rows, rowId, finalTextRef), inputs, turnStarted, failureCode, ...(firstAnswer === undefined ? {} : { firstAnswer }) };
  const cost = session?.cost ?? null;
  const timing = runTimingOf(rows);
  const claim = attemptClaim(text, verdict, result.ok, projectTurnChecks(rows).at(-1)?.status ?? null);
  const evaluation: AttemptEvaluation = { taskId: task.id, attempt, agentSessionId: sessionId, ...attemptHarness(rows, variantInputs(plan, template)), verdict, criteria, timing, claim, ...facts };
  const record: EvalAttemptRecord = { attempt, sessionId, outcome: result.ok ? "completed" : "unavailable",
    reason: result.ok ? simulatedReason : turnStarted ? result.reason : `the attempt never started its turn: ${result.reason}`, verdict, graders, durationMs,
    usage: session?.usage ?? null, cost: cost === null ? null : { status: cost.status, attributedUsd: cost.attributedSubtotalUsd, unknownRequests: cost.unknownRequests },
    criteria, timing, harnessDigest: evaluation.harnessDigest, variantDigest: evaluation.variantDigest, claim, ...facts };
  options.onProgress?.(`${label} ${verdict}${result.ok ? (simulatedReason === null ? "" : " (simulated)") : ` (${result.reason})`}`);
  return { record, evaluation, cost };
}

/** HL-31: before any session, a prompt switch whose tools a task's attempts are not offered, or may not call, is refused. */
function assertSwitchTools(options: RunEvalSuiteOptions, task: EvalTask): void {
  const tools = task.tools ?? options.loaded.suite.defaults.tools;
  const classes: readonly string[] = task.allowedActionClasses ?? options.loaded.suite.defaults.allowedActionClasses;
  for (const need of switchToolNeeds(options.variant!.switches)) {
    const refuse = (why: string) => new Error(`task ${task.id}: the switch ${need.switch} needs ${need.tools.join(", ")}; ${why}`);
    if (tools === "none") throw refuse("the task's tools are none");
    for (const tool of need.tools) {
      const actionClass = NATIVE_BUILTIN_CAPABILITIES.find((capability) => capability.name === tool)?.actionClass;
      if (actionClass !== undefined && !classes.includes(actionClass)) throw refuse(`${actionClass} is not an allowed action class`);
    }
  }
}

/**
 * R2: a credential reference the route names but the workspace cannot resolve stops the run before any attempt, with
 * the credential guidance; it is a local setup problem, not a provider-side failure.
 */
function assertCredentialsResolve(options: RunEvalSuiteOptions): void {
  const named = [options.provider, options.judgeProvider].flatMap(selection => {
    const ref = selection === undefined ? null : resolvedTrialRoute(selection).credential;
    return selection === undefined || ref === null ? [] : [{ selection, ref: credentialRef(ref) }];
  });
  const credentials = new LocalCredentialsService({ projectDir: options.workspace, watch: false, projectEnvAdmitted, needs: named.map(({ ref }) => ref) });
  for (const { selection, ref } of named) {
    if (credentials.describe(ref).configured) continue;
    const guidance = nativeFailureGuidance("MISSING_CREDENTIAL");
    throw new Error(`the credential ${ref} for provider ${selection.providerId} could not be resolved, so no attempt was run. ${guidance.summary} ${guidance.nextAction}`);
  }
}

function assertEvaluatorUnchanged(options: RunEvalSuiteOptions): void {
  if (options.expectedEvaluator !== undefined && evaluatorDigest() !== options.expectedEvaluator)
    throw new Error("The evaluator changed. Review the installed evaluator again before running the suite.");
}

/** HL-48: everything that decides a run's attempts, the inputs of its resume key. */
export function runKeyInputs(options: RunEvalSuiteOptions, selected: readonly EvalTask[]): Record<string, unknown> {
  const route = (provider: TrialProviderSelection | undefined) => provider === undefined ? null
    : { providerId: provider.providerId, model: provider.model ?? null, baseUrl: provider.baseUrl ?? null, maxSteps: provider.maxSteps ?? null };
  return { suiteSha256: options.loaded.suiteSha256, fixtures: fixtureManifest(options.loaded, "fixtures"), graderFixtures: fixtureManifest(options.loaded, "graderFixtures"),
    provider: route(options.provider), judge: route(options.judgeProvider), agentId: options.agentId ?? DEFAULT_EVAL_AGENT_ID, graderMode: options.allowUnconfinedGraders === true,
    attemptsPerTask: options.attempts, tasks: selected.map((task) => task.id).sort(), taskSelection: options.taskIds === undefined ? null : [...options.taskIds].sort(),
    personaSha256: options.persona === undefined ? null : sha256Hex(options.persona), evaluatorDigest: evaluatorDigest(), calibrations: calibrationsInForce(options, selected),
    ...(options.variant === undefined ? {} : { variant: { id: options.variant.id, role: options.variant.role, switches: switchDigestInputs(options.variant.switches) } }),
    ...(options.scriptedApproval === undefined ? {} : { scriptedApproval: options.scriptedApproval }),
    ...(options.loaded.suite.defaults.context === "none" ? { context: "none" } : {}) };
}

/** HL-17: `{ judge }` for the summary when a judge session ran, else nothing. */
const judgeSummary = (attempts: readonly EvalAttemptRecord[]): { judge?: JudgeUsage } => { const judge = judgeUsageOf(attempts); return judge === null ? {} : { judge }; };

/** HL-14a: the results' `variant` section: the arm, and the route as it resolves (what `rank` compares); never a credential. */
function variantSection(options: RunEvalSuiteOptions): VariantSection | null {
  if (options.variant === undefined) return null;
  const route = (selection: TrialProviderSelection) => { const resolved = resolvedTrialRoute(selection); return { providerId: resolved.providerId, model: resolved.model, baseUrl: resolved.baseUrl }; };
  const { id, role, switches, personaSha256 } = options.variant;
  return { id, role, switches: [...switches], personaSha256, route: { ...route(options.provider), maxSteps: options.provider.maxSteps ?? null },
    judge: options.judgeProvider === undefined ? null : route(options.judgeProvider) };
}

/** R2: per judge key the selected tasks' judge checks resolve to, the digest of the calibration record in force, or null. */
function calibrationsInForce(options: RunEvalSuiteOptions, selected: readonly EvalTask[]): Record<string, string | null> {
  const out: Record<string, string | null> = {};
  for (const check of selected.flatMap((task) => task.criteria.flatMap((criterion) => criterion.checks))) {
    if (check.type !== "llm_judge") continue;
    const labels = options.loaded.labelSets.get(check.labels);
    if (labels === undefined) continue;
    const snapshot = { ...labels, sha256: sha256Hex(labels.bytes) };
    const key = judgeKey(options.judgeProvider ?? options.provider, check, snapshot.sha256);
    const found = findCalibration(options.workspace, key, snapshot);
    out[sha256Hex(canonicalize(key))] = found.status === "calibrated" ? found.recordSha256 : null;
  }
  return out;
}

export async function runEvalSuite(options: RunEvalSuiteOptions): Promise<{ results: EvalResults; resultsSha256: string; json: string }> {
  if (options.scriptedApproval !== undefined && (options.provider.providerId !== "stub" || !options.stubTransport
    || options.provider.baseUrl || options.provider.credential || options.provider.leaseToken || options.judgeProvider
    || options.allowUnconfinedGraders || !["allow", "deny", "unavailable"].includes(options.scriptedApproval))) {
    throw new Error("Scripted approval is limited to a confined scripted stub evaluation without provider credentials or a judge.");
  }
  // The audit row and the receipts need signed rows: no-sign mode cannot produce a traceable run.
  if (process.env.AMC_NO_SIGN === "1") throw new Error("no-sign mode does not authorize eval suite runs: their signed sessions and audit row cannot be produced");
  if (!Number.isSafeInteger(options.attempts) || options.attempts < 1 || options.attempts > MAX_ATTEMPTS) throw new Error(`--attempts must be an integer from 1 to ${MAX_ATTEMPTS}`);
  const { suite } = options.loaded;
  const selected = options.taskIds === undefined ? suite.tasks : suite.tasks.filter((task) => options.taskIds!.includes(task.id));
  if (options.taskIds !== undefined) for (const id of options.taskIds) if (!suite.tasks.some((task) => task.id === id)) throw new Error(`unknown task ${id}`);
  assertEvaluatorUnchanged(options);
  if (options.expectedInputs !== undefined && sha256Hex(canonicalize(suiteInputs(options.loaded, selected.map(task => task.id)))) !== options.expectedInputs)
    throw new Error("The suite or selected starting files changed. Review the suite and file hashes again before running it.");
  if (options.persona !== undefined) for (const task of selected) if (task.systemPrompt !== undefined) throw new Error(`task ${task.id} sets its own systemPrompt, which would replace the persona being measured`);
  if (options.variant !== undefined) for (const task of selected) assertSwitchTools(options, task);
  if (options.judgeProvider !== undefined) assertJudgeRoute(options.judgeProvider);
  assertCredentialsResolve(options);
  if (options.resume !== true) return runEvalSuiteOnce(options, selected, null);
  // HL-48: one run per key at a time; the lock is taken before the store is opened (opening may move a folder aside).
  const inputs = runKeyInputs(options, selected);
  const release = lockRunKey(options.workspace, inputs);
  try {
    const sealed = sealedSessionIds(options.workspace);
    const store = openRunStore(options.workspace, inputs, options.fresh === true, (runId) => sealed.has(`eval-suite-${runId}`));
    for (const note of store.notes) options.onProgress?.(note);
    return await runEvalSuiteOnce(options, selected, store);
  } finally { release(); }
}

async function runEvalSuiteOnce(options: RunEvalSuiteOptions, selected: readonly EvalTask[], store: RunStore | null): Promise<{ results: EvalResults; resultsSha256: string; json: string }> {
  const { suite } = options.loaded;
  const agentId = options.agentId ?? DEFAULT_EVAL_AGENT_ID;
  const runId = store?.runId ?? randomUUID().replace(/-/g, "").slice(0, 16);
  const ledger = store === null ? null : settledLedger(options.workspace);
  // Attempts live inside `workspace/output/`, the only area the shipped `fs.write` / `fs.edit` allowlist permits; the
  // attempt-scope guard then confines each attempt to its own directory. Anywhere else, every governed write is denied
  // by the allowlist before the eval guard is reached, and no task could ever write its answer.
  const runRoot = freshRunDirectory(options.workspace, runId);
  const startedAt = store?.createdAt ?? Date.now();
  const tasks: Array<{ taskId: string; attempts: EvalAttemptRecord[]; score: TaskScore; tags?: readonly string[] }> = [];
  const evaluations: AttemptEvaluation[] = [];
  const durations: number[] = [];
  const variant = variantSection(options);

  await withCleanup(async () => {
    for (const task of selected) {
      const records: EvalAttemptRecord[] = [];
      for (let attempt = 1; attempt <= options.attempts; attempt += 1) {
        assertEvaluatorUnchanged(options);
        const { record, evaluation } = await settledOrRun(store, ledger, { options, task, attempt, runId, runRoot, agentId });
        durations.push(record.durationMs);
        records.push({ ...record, completion: suiteCompletion(record) });
        evaluations.push(evaluation);
      }
      tasks.push({ taskId: task.id, attempts: records, score: scoreTask(task.id, records.map((record) => record.verdict)), ...(task.tags.length === 0 ? {} : { tags: task.tags }) });
    }
  }, () => { if (!options.keepDirs) rmSync(runRoot, { recursive: true, force: true }); });
  const summary = summarizeSuite(tasks.map((task) => task.score), durations);
  assertEvaluatorUnchanged(options);
  const evaluator = recordEvaluation(options.workspace, runId, options.loaded.suiteSha256, evaluations);
  const results: EvalResults = { schema: EVAL_RESULTS_SCHEMA, runId, suiteId: suite.suiteId, suiteSha256: options.loaded.suiteSha256, suitePath: options.loaded.path, fixtures: fixtureDigests(options.loaded),
    provider: { providerId: options.provider.providerId, model: options.provider.model ?? null }, agentId, amcVersion, startedAt, endedAt: Date.now(), attemptsPerTask: options.attempts,
    taskSelection: options.taskIds === undefined ? null : [...options.taskIds], graderMode: options.allowUnconfinedGraders ? "unsafe-unconfined-allowed" : "confined-or-refused", tasks,
    summary: { ...summary, claims: summarizeClaims(tasks.flatMap((task) => task.attempts)), cost: runCost(tasks.flatMap((task) => task.attempts)),
      ...judgeSummary(tasks.flatMap((task) => task.attempts)), ...(selected.some((task) => task.tags.length > 0) ? { byTag: summarizeByTag(selected.map((task) => ({ taskId: task.id, tags: task.tags })), tasks.map((task) => task.score)) } : {}) },
    graderFixtures: fixtureDigests(options.loaded, "graderFixtures"), evaluator,
    grading: gradingManifest({ loaded: options.loaded, tasks: selected, provider: options.provider, ...(options.judgeProvider === undefined ? {} : { judgeProvider: options.judgeProvider }), allowUnconfined: options.allowUnconfinedGraders === true,
      taskSelection: options.taskIds === undefined ? null : [...options.taskIds], graded: tasks, scriptedApproval: options.scriptedApproval }),
    ...(variant === null ? {} : { variant }) };
  const json = JSON.stringify(results, null, 2);
  const resultsSha256 = sha256Hex(json);
  recordRun(options.workspace, results, resultsSha256);
  if (store !== null) writeRunResults(store, json);
  return { results, resultsSha256, json };
}
