/**
 * HP-36: the evaluator's part of `amc eval suite`: per-criterion lines and timing in `run`, `calibrate` (judge
 * calibration against a suite's labelled sets, D-12) and `rank` (variants by verified criteria, time only as a
 * tiebreaker). Every string that came from a suite, a session row or a model is escaped before it is printed.
 */
import type { Command } from "commander";
import { readFileSync } from "node:fs";
import { basename, resolve } from "node:path";
import chalk from "chalk";
import type { ClaimEnvelope } from "./claims/eligibility/index.js";
import { emitClaimResult } from "./cli/claimOutput.js";
import type { CriterionVerdict } from "./eval/evaluator.js";
import type { RunTiming } from "./eval/runTiming.js";
import type { LoadedSuite } from "./eval/suiteLoader.js";
import type { EvalResults } from "./eval/suiteRunner.js";
import { oneLineText } from "./utils/terminalEscape.js";

type SuiteClaim = (producer: string, providerId: unknown) => ClaimEnvelope;
interface ProviderOptions { provider?: string; model?: string; baseUrl?: string; credential?: string; json?: boolean }

const text = (value: string): string => oneLineText(value, 200);

/** Lines for the named criteria that did not pass, and every advisory one. */
export function describeCriteria(attempts: ReadonlyArray<{ readonly attempt: number; readonly criteria?: readonly CriterionVerdict[] }>): string[] {
  return attempts.flatMap((attempt) => (attempt.criteria ?? []).filter((c) => !/^grader-\d+$/.test(c.id) && (c.status !== "pass" || c.advisory))
    .map((c) => chalk.gray(`    #${attempt.attempt} ${text(c.id)} ${c.status}: ${text(c.reason)}${c.advisory ? " (advisory, not counted)" : c.required ? "" : " (optional)"}${c.status === "pass" ? "" : ` - ${text(c.detail)}`}`)));
}

function sumKnown(timings: readonly RunTiming[], key: "modelMs" | "toolMs" | "approvalWaitMs"): string {
  const unknown = timings.filter((timing) => timing[key] === null).length;
  return unknown > 0 ? `unknown in ${unknown} attempt(s)` : `${timings.reduce((sum, timing) => sum + (timing[key] ?? 0), 0)} ms`;
}

/** The evaluator summary under `eval suite run`. */
export function describeEvaluation(results: EvalResults, loaded: LoadedSuite): string[] {
  const attempts = results.tasks.flatMap((task) => task.attempts);
  const timings = attempts.map((attempt) => attempt.timing);
  const judges = attempts.flatMap((attempt) => attempt.criteria.flatMap((c) => c.checks)).filter((check) => check.type === "llm_judge");
  const lines = [`  time: model ${sumKnown(timings, "modelMs")}, tools ${sumKnown(timings, "toolMs")}, approval wait ${sumKnown(timings, "approvalWaitMs")} (not scored)`,
    chalk.gray(`  graded by evaluator session ${text(results.evaluator.sessionId)} (${results.evaluator.version}, ${results.evaluator.digest.slice(0, 16)}), ${results.evaluator.harnessDigests.length} harness digest(s)`)];
  const uncalibrated = judges.filter((check) => check.reason === "judge-uncalibrated").length;
  if (uncalibrated > 0) lines.push(chalk.yellow(`  ${uncalibrated} judge check(s) not run: no valid calibration. Run "amc eval suite calibrate ${text(loaded.path)}" first.`));
  if (results.provider.providerId === "stub" && judges.some((check) => check.status === "pass" || check.status === "fail")) {
    lines.push(chalk.gray("  stub judge: a fixed rule (the rubric's quoted phrase in the answer); it shows the judge path, not judgement."));
  }
  for (const task of loaded.suite.tasks) {
    const commands = [...task.graders, ...task.criteria.flatMap((c) => c.checks)].some((check) => check.type === "script" || check.type === "tests");
    if (commands && loaded.fixtures.has(task.id) && !loaded.graderFixtures.has(task.id)) {
      lines.push(chalk.gray(`  task ${text(task.id)}: its command grader runs from the fixture, which the agent can read; grader-only files belong in graderFixture.`));
    }
  }
  return lines;
}

function selection(opts: ProviderOptions): { providerId: string; model?: string; baseUrl?: string; credential?: string } {
  return { providerId: opts.provider ?? "stub", ...(opts.model === undefined ? {} : { model: opts.model }), ...(opts.baseUrl === undefined ? {} : { baseUrl: opts.baseUrl }),
    ...(opts.credential === undefined ? {} : { credential: opts.credential }) };
}

async function calibrateAction(suitePath: string, opts: ProviderOptions, claim: SuiteClaim): Promise<void> {
  const { loadEvalSuite } = await import("./eval/suiteLoader.js");
  const { calibrateJudge, calibrationStats, recordCalibration, CALIBRATION_RULE } = await import("./eval/suiteJudgeCalibration.js");
  if (process.env.AMC_NO_SIGN === "1") throw new Error("no-sign mode cannot calibrate a judge: the calibration record must be signed");
  const loaded = loadEvalSuite(suitePath);
  const provider = selection(opts);
  const judges = loaded.suite.tasks.flatMap((task) => task.criteria.flatMap((criterion) => criterion.checks.flatMap((check) => check.type === "llm_judge" ? [{ task: task.id, criterion: criterion.id, check }] : [])));
  if (judges.length === 0) throw new Error("the suite has no llm_judge checks to calibrate");
  const out = [];
  for (const judge of judges) {
    const record = await calibrateJudge({ workspace: process.cwd(), provider, check: judge.check, labelSet: loaded.labelSets.get(judge.check.labels)!.bytes, label: `${loaded.suite.suiteId}:${judge.task}` });
    out.push({ task: judge.task, criterion: judge.criterion, recordSha256: recordCalibration(process.cwd(), record), ...calibrationStats(record.counts), counts: record.counts });
  }
  const result = { suiteId: loaded.suite.suiteId, provider, rule: CALIBRATION_RULE, judges: out };
  if (emitClaimResult(chalk.bold(`Judge calibration for ${text(loaded.suite.suiteId)} (${text(provider.providerId)}${provider.model ? `/${text(provider.model)}` : ""})`), result, claim("eval-suite:calibrate", provider.providerId), opts)) return;
  for (const judge of out) {
    console.log(`  ${text(judge.task)}/${text(judge.criterion)}: ${judge.calibrated ? chalk.green("calibrated") : chalk.yellow("not calibrated")}, agreement ${judge.agreement.toFixed(2)}, kappa ${judge.kappa.toFixed(2)} over ${judge.items} labelled item(s)`);
    console.log(chalk.gray(`    record ${judge.recordSha256.slice(0, 16)}; needs ${CALIBRATION_RULE.minItems}+ items, ${CALIBRATION_RULE.minPerLabel}+ of each label, agreement ${CALIBRATION_RULE.minAgreement}+, kappa ${CALIBRATION_RULE.minKappa}+`));
  }
  if (provider.providerId === "stub") console.log(chalk.gray("  stub judge: a fixed rule (the rubric's quoted phrase in the answer); this checks the calibration path, not a model."));
}

async function rankAction(paths: readonly string[], opts: { json?: boolean }, claim: SuiteClaim): Promise<void> {
  const { verifyEvaluatedResults } = await import("./eval/evaluatorRecord.js");
  const { rankVariants, RANKING_RULE, TIE_TOLERANCE } = await import("./eval/variantRanking.js");
  if (process.env.AMC_NO_SIGN === "1") throw new Error("no-sign mode cannot rank: the results and verdicts it would check are not signed");
  const inputs = paths.map((path) => {
    const json = readFileSync(resolve(path), "utf8");
    const check = verifyEvaluatedResults(process.cwd(), json);
    if (!check.ok) throw new Error(`${path} does not match its signed records (${check.problems.join(", ")}); an edited results file is never ranked`);
    const results = JSON.parse(json) as EvalResults;
    return { id: paths.filter((other) => basename(other) === basename(path)).length > 1 ? path : basename(path), results, legacy: check.legacy };
  });
  const ranking = rankVariants(inputs);
  const result = { rule: RANKING_RULE, tolerance: TIE_TOLERANCE, timeBasis: "model+tool", ranking };
  if (emitClaimResult(chalk.bold(`Ranking of ${inputs.length} variant(s)`), result, claim("eval-suite:rank", inputs[0]!.results.provider.providerId), opts)) return;
  for (const variant of ranking) {
    console.log(`  ${String(variant.rank).padStart(2)}. ${text(variant.id)}: ${variant.attemptsPassed}/${variant.attempts} attempts passed, ${variant.requiredPassed}/${variant.requiredTotal} required criteria, ${variant.optionalPassed} optional; time ${variant.timeMs === null ? "unknown" : `${variant.timeMs} ms`}${variant.tie ? chalk.yellow(` (tie: ${variant.tie})`) : ""}`);
    console.log(chalk.gray(`      harness ${variant.recordedHarness.length === 1 ? text(variant.recordedHarness[0]!.slice(0, 16)) : `${variant.recordedHarness.length} different harnesses across attempts`}`));
  }
  console.log(chalk.gray(`  rule: ${RANKING_RULE}`));
  if (inputs.some((input) => input.legacy)) console.log(chalk.gray("  a results file from before the evaluator has no criteria or timing: its graders count as required criteria and its time is unknown."));
}

export function registerEvalSuiteEvaluatorCommands(suite: Command, claim: SuiteClaim): void {
  suite.command("calibrate")
    .description("Calibrate a suite's judge checks against their labelled sets; a judge is used only once calibrated")
    .argument("<suite>", "suite YAML (amc.eval-suite/v1)")
    .option("--provider <id>", "provider route for the judge: stub, or a configured provider id", "stub")
    .option("--model <model>", "model for the provider route")
    .option("--base-url <url>", "provider base URL override")
    .option("--credential <ref>", "credential reference for the provider")
    .option("--json", "Output as JSON")
    .action(async (suitePath: string, opts: ProviderOptions) => {
      try { await calibrateAction(suitePath, opts, claim); } catch (error) {
        console.error(chalk.red(`eval suite calibrate failed: ${text(error instanceof Error ? error.message : String(error))}`));
        process.exitCode = 1;
      }
    });
  suite.command("rank")
    .description("Rank variants (results files of one suite) by verified criteria; time only breaks ties")
    .argument("<results...>", "results JSON files from `eval suite run --out`, one per variant")
    .option("--json", "Output as JSON")
    .action(async (paths: string[], opts: { json?: boolean }) => {
      try { await rankAction(paths, opts, claim); } catch (error) {
        console.error(chalk.red(`eval suite rank failed: ${text(error instanceof Error ? error.message : String(error))}`));
        process.exitCode = 1;
      }
    });
}
