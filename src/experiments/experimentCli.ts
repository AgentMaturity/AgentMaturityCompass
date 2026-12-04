import { realpathSync } from "node:fs";
import { basename, dirname, resolve } from "node:path";
import { z } from "zod";
import { createExperimentBudget } from "../budgets/experimentBudget.js";
import { readContained } from "../utils/containedFs.js";
import { assertNoDuplicateJsonKeys } from "../utils/json.js";
import chalk from "chalk";
import type { ExperimentReport } from "../types.js";
import {
  analyzeExperiment,
  createExperiment,
  ExperimentInputError,
  gateExperiment,
  listExperiments,
  loadLatestExperimentRun,
  runExperiment, runExperimentAsync,
  setExperimentBaseline,
  setExperimentCandidate
} from "./experimentRunner.js";
import { resolveAgentId } from "../fleet/paths.js";
import { runExecutedExperimentAsync } from "./executedExperiment.js";
import { canonicalize } from "../utils/json.js";
import { sha256Hex } from "../utils/hash.js";
import { providerTrialRunner, resolvedTrialRoute, type TrialProviderSelection } from "./nativeTrialRunner.js";
import type { TrialLimits } from "./trialExecutor.js";
import {
  listGovernedOptimizerRuns,
  loadGovernedOptimizerRun,
  writeGovernedOptimizerRun
} from "./governedOptimizer.js";

/** Task outcomes only; promotion still requires the experiment gate's separate policy checks. */
export function experimentReportExitCode(report: Pick<ExperimentReport, "cases">): 0 | 1 | 3 {
  if (report.cases.some(row => row.candidateStatus === "failed" || (row.candidateStatus === undefined && row.candidateSuccess === false))) return 1;
  if (report.cases.length === 0 || report.cases.some(row => row.candidateSuccess !== true || typeof row.baselineSuccess !== "boolean" ||
      row.candidateStatus === "unavailable" || row.baselineStatus === "unavailable" || row.paired === false)) return 3;
  return 0;
}

function printExperimentReportOutcome(operation: "run" | "analysis", report: ExperimentReport): 0 | 1 | 3 {
  const exitCode = experimentReportExitCode(report);
  const verdict = { 0: chalk.green(`Experiment ${operation} PASSED`), 1: chalk.red(`Experiment ${operation} FAILED`), 3: chalk.yellow(`Experiment ${operation} INCONCLUSIVE`) };
  console.log(verdict[exitCode]);
  return exitCode;
}

/** Terminal presentation stays separate from the API/Studio runner wrapper. */
export async function experimentRunCommandCli(params: Parameters<typeof experimentRunCliAsync>[0], normalizeError: (error: unknown) => string): Promise<void> {
  const out = await experimentRunCliAsync(params).catch((error: unknown) => {
    throw new Error(`Experiment run ERROR: ${normalizeError(error)}`, { cause: error });
  });
  const exitCode = printExperimentReportOutcome("run", out.report);
  console.log(`Experiment run recorded: ${out.report.runId}`);
  if (out.nativeBudget) {
    const b = out.nativeBudget;
    console.log(`Native budget USD: cap=${b.maxCostUsd} reserved=${b.reservedCostUsd} reportedSubtotal=${b.measuredCostUsd ?? "unknown"} reportedRequests=${b.measuredRequests} complete=${b.settlementComplete}`);
  }
  console.log(`json=${out.jsonPath}`);
  console.log(`md=${out.mdPath}`);
  process.exitCode = exitCode;
}

/** Analyze the same verified report and render task outcomes without changing the core return contract. */
export function experimentAnalyzeCommandCli(params: Parameters<typeof experimentAnalyzeCli>[0], normalizeError: (error: unknown) => string): void {
  let out: ReturnType<typeof experimentAnalyzeCli>;
  try {
    out = experimentAnalyzeCli(params);
  } catch (error: unknown) {
    throw new Error(`Experiment analysis ERROR: ${normalizeError(error)}`, { cause: error });
  }
  const exitCode = printExperimentReportOutcome("analysis", out.report);
  console.log(`Experiment analysis written: ${out.outFile ?? "none"}`);
  process.exitCode = exitCode;
}

export function experimentCreateCli(params: {
  workspace: string;
  agentId?: string;
  name: string;
  casebookId: string;
}) {
  return createExperiment(params);
}

export function experimentSetBaselineCli(params: {
  workspace: string;
  agentId?: string;
  experimentId: string;
  config: "current" | { path: string };
}) {
  return setExperimentBaseline(params);
}

export function experimentSetCandidateCli(params: {
  workspace: string;
  agentId?: string;
  experimentId: string;
  candidateFile: string;
}) {
  return setExperimentCandidate(params);
}

export function experimentRunCli(params: {
  workspace: string;
  agentId?: string;
  experimentId: string;
  mode: "supervise" | "sandbox";
  /** Evidence window covering the candidate configuration's own run. */
  candidateWindow?: string;
  candidateAgentId?: string;
}) {
  return runExperiment(params);
}

export const trialBudgetSpec = z.strictObject({
  maxCostUsd: z.number().nonnegative().finite(),
  maxRequestsPerExecution: z.strictObject({
    baseline: z.number().int().safe().nonnegative(),
    candidate: z.number().int().safe().nonnegative(),
  }),
});

function budgetFromFile(workspace: string, agentId: string, file: string) {
  const path = resolve(file);
  const text = new TextDecoder("utf-8", { fatal: true }).decode(readContained(realpathSync(dirname(path)), basename(path), 8192));
  const value: unknown = JSON.parse(text);
  assertNoDuplicateJsonKeys(text);
  return createExperimentBudget({ workspace, agentId, ...trialBudgetSpec.parse(value) });
}

/** `executeTrials`: run both configurations here over the held-out cases (GAP-WP04) instead of reading a candidate window. */
export async function experimentRunCliAsync(params: Parameters<typeof experimentRunCli>[0] & { executeTrials?: TrialProviderSelection & { limits?: Partial<TrialLimits>; resumeKey?: string; budgetFile?: string; budget?: z.infer<typeof trialBudgetSpec> } },
  options: { beforePublish?: () => void; coordination?: {binding:string;assertCurrent:()=>void} } = {}): Promise<ReturnType<typeof experimentRunCli> & { nativeBudget?: ReturnType<ReturnType<typeof createExperimentBudget>["snapshot"]> }> {
  const { executeTrials, ...run } = params;
  if (executeTrials === undefined) return await runExperimentAsync(run, options);
  if (run.candidateWindow !== undefined || run.candidateAgentId !== undefined) throw new ExperimentInputError("executed trials read their own evidence; omit the candidate window and agent");
  const agentId = resolveAgentId(run.workspace, run.agentId);
  let runner: ReturnType<typeof providerTrialRunner>;
  try { runner = providerTrialRunner(run.workspace, agentId, executeTrials); }
  catch (error) { throw new ExperimentInputError(error instanceof Error ? error.message : String(error)); }
  if (executeTrials.budget && executeTrials.budgetFile) throw new ExperimentInputError("Supply one trial budget.");
  const budget = executeTrials.budget ? createExperimentBudget({workspace:run.workspace,agentId,...trialBudgetSpec.parse(executeTrials.budget)})
    : executeTrials.budgetFile === undefined ? undefined : budgetFromFile(run.workspace, agentId, executeTrials.budgetFile);
  const resume = executeTrials.resumeKey === undefined ? undefined : {
    key: executeTrials.resumeKey,
    executorConfigSha256: sha256Hex(canonicalize({
      route: resolvedTrialRoute(executeTrials),
      ...(options.coordination ? {studioCoordinator:options.coordination.binding} : {}),
      maxSteps: executeTrials.maxSteps ?? null,
      lease: executeTrials.leaseToken ? sha256Hex(executeTrials.leaseToken) : null,
    })),
  };
  const result = await runExecutedExperimentAsync({
    workspace: run.workspace, agentId, experimentId: run.experimentId, mode: run.mode,
    trials: { ...runner, resume, budget, limits: executeTrials.limits },
  }, { beforePublish:options.beforePublish, beforeResumeSlot:options.coordination?.assertCurrent });
  return budget ? { ...result, nativeBudget: budget.snapshot() } : result;
}

export function experimentAnalyzeCli(params: {
  workspace: string;
  agentId?: string;
  experimentId: string;
  outFile?: string;
  all?: boolean;
}) {
  return analyzeExperiment(params);
}

export function experimentGateCli(params: {
  workspace: string;
  agentId?: string;
  experimentId: string;
  policyPath: string;
}) {
  return gateExperiment(params);
}

export function experimentListCli(params: { workspace: string; agentId?: string }) {
  return listExperiments(params);
}

export { ExperimentInputError };

export function experimentLatestRunCli(params: { workspace: string; agentId?: string; experimentId: string }) {
  return loadLatestExperimentRun(params);
}

export function experimentOptimizeCli(params: {
  workspace: string;
  agentId?: string;
  rcaSelector?: string;
}) {
  return writeGovernedOptimizerRun(params);
}

export function experimentOptimizerListCli(params: {
  workspace: string;
  agentId?: string;
  limit?: number;
  redacted?: boolean;
}) {
  return listGovernedOptimizerRuns(params);
}

export function experimentOptimizerShowCli(params: {
  workspace: string;
  agentId?: string;
  selector: string;
  redacted?: boolean;
}) {
  return loadGovernedOptimizerRun(params);
}
