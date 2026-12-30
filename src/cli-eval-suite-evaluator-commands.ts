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
import type { ClaimSummary } from "./eval/suiteScoring.js";
import type { EvalJudgeCheck } from "./eval/suiteSchema.js";
import type { RankedVariant } from "./eval/variantRanking.js";
import { personConfirms, type PersonCheck } from "./cli-skills-commands.js";
import type { EvalResults } from "./eval/suiteRunner.js";
import { oneLineText } from "./utils/terminalEscape.js";
import { isVaultLockedError } from "./vault/vaultLockedError.js";
import { describeOrdinary } from "./cli-eval-suite-lines.js";

type SuiteClaim = (producer: string, providerId: unknown) => ClaimEnvelope;
interface ProviderOptions { provider?: string; model?: string; baseUrl?: string; credential?: string; json?: boolean }

const text = (value: string): string => oneLineText(value, 200);

/** Lines for the named criteria that did not pass, and every advisory one. */
export function describeCriteria(attempts: ReadonlyArray<{ readonly attempt: number; readonly criteria?: readonly CriterionVerdict[] }>): string[] {
  return attempts.flatMap((attempt) => (attempt.criteria ?? []).flatMap((c) => {
    const lines = !/^grader-\d+$/.test(c.id) && (c.status !== "pass" || c.advisory)
      ? [chalk.gray(`    #${attempt.attempt} ${text(c.id)} ${c.status}: ${text(c.reason)}${c.advisory ? " (advisory, not counted)" : c.required ? "" : " (optional)"}${c.status === "pass" ? "" : ` - ${text(c.detail)}`}`)] : [];
    // HP-36 review: how every command check that ran was confined, also when it passed.
    // HL-44: the judge's quote is agent text, shown only as one escaped line.
    for (const check of c.checks) if (check.type === "llm_judge" && check.evidence) lines.push(chalk.gray(`    #${attempt.attempt} ${text(c.id)} judge evidence at ${check.evidence.offset}: "${oneLineText(check.evidence.quote, 300)}"`));
    for (const check of c.checks) if (check.confined !== undefined && check.status === "pass") {
      lines.push(chalk.gray(`    #${attempt.attempt} ${text(c.id)} command ran ${check.confined ? `confined (${text(check.backend ?? "?")})` : "UNCONFINED (--unsafe-unconfined-graders)"}`));
    }
    return lines;
  }));
}

/** HL-12: one line with the claim counts and the false claims as a count over its n, only when some attempt claimed done. */
export function describeClaims(claims: ClaimSummary): string[] {
  if (claims.claimed === 0) return [];
  return [`  claims of done: ${claims.claimed} (claimed-pass ${claims.claimedPass}, claimed-fail ${claims.claimedFail}, claimed-unchecked ${claims.claimedUnchecked}); false claims ${claims.claimedFail} of ${claims.claimedPass + claims.claimedFail}`];
}

function sumKnown(timings: readonly RunTiming[], key: "modelMs" | "toolMs" | "approvalWaitMs"): string {
  const unknown = timings.filter((timing) => timing[key] === null).length;
  return unknown > 0 ? `unknown in ${unknown} attempt(s)` : `${timings.reduce((sum, timing) => sum + (timing[key] ?? 0), 0)} ms`;
}

/** The evaluator summary under `eval suite run`; `judge` is the judge route as given on the command line, when one was. */
export function describeEvaluation(results: EvalResults, loaded: LoadedSuite, judge?: { readonly baseUrl?: string; readonly credential?: string }): string[] {
  const attempts = results.tasks.flatMap((task) => task.attempts);
  const timings = attempts.map((attempt) => attempt.timing);
  const judges = attempts.flatMap((attempt) => attempt.criteria.flatMap((c) => c.checks)).filter((check) => check.type === "llm_judge");
  const lines = [`  time: model ${sumKnown(timings, "modelMs")}, tools ${sumKnown(timings, "toolMs")}, approval wait ${sumKnown(timings, "approvalWaitMs")} (not scored)`,
    chalk.gray(`  graded by evaluator session ${text(results.evaluator.sessionId)} (${results.evaluator.version}, ${results.evaluator.digest.slice(0, 16)}), ${results.evaluator.harnessDigests.length} harness digest(s)`)];
  const uncalibrated = judges.filter((check) => check.reason === "judge-uncalibrated").length;
  // HL-45: the judge route, as the manifest records it (the subject's when no judge route was given).
  const judgeRoute = results.grading.judges[0]?.judge ?? { providerId: results.provider.providerId, model: results.provider.model ?? "" };
  const same = judges.filter((check) => check.sameFamily === true).length;
  if (same > 0) lines.push(chalk.yellow(`  ${same} judge check(s) have a judge route of the subject's vendor family, or of a family AMC does not know (counted whether or not the check ran).`));
  const evidenceErrors = judges.filter((check) => check.reason.startsWith("judge-evidence-")).length;
  if (evidenceErrors > 0) lines.push(chalk.yellow(`  ${evidenceErrors} judge check(s) are errors: the judge said NONE for a pass, or quoted text that is not in the answer it was shown.`));
  if (uncalibrated > 0) {
    // The credential is named only as a placeholder: its reference is never printed.
    const route = `--provider ${text(judgeRoute.providerId)}${judgeRoute.model ? ` --model ${text(judgeRoute.model)}` : ""}${judge?.baseUrl === undefined ? "" : ` --base-url ${text(judge.baseUrl)}`}`
      + (judge?.credential === undefined ? "" : " --credential <ref>");
    lines.push(chalk.yellow(`  ${uncalibrated} judge check(s) not run: no valid calibration. Run "amc eval suite calibrate ${text(loaded.path)} ${route}" first.`));
  }
  if (judgeRoute.providerId === "stub" && judges.some((check) => check.status === "pass" || check.status === "fail")) {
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

interface CalibrateOptions extends ProviderOptions { acceptLabels?: string }
type Judge = { task: string; criterion: string; check: EvalJudgeCheck };

/** `--accept-labels <digest>`: a person at a terminal accepts the labelled set with exactly that digest, then it is recorded. */
async function acceptLabels(loaded: LoadedSuite, digest: string, person: PersonCheck): Promise<void> {
  const { acceptLabelsAsPerson } = await import("./eval/labelProvenance.js");
  const { parseLabelSet } = await import("./eval/suiteJudgeCalibration.js");
  const match = [...loaded.labelSets.entries()].find(([, labels]) => labels.sha256 === digest);
  if (match === undefined) throw new Error(`no labelled set of this suite has the digest ${text(digest)}; run "amc eval suite calibrate" without --accept-labels to see them`);
  const items = parseLabelSet(match[1].bytes).items;
  console.log(`Labelled set ${text(match[0])}: ${items.length} item(s), ${items.filter((item) => item.label === "pass").length} labelled pass, sha256 ${digest}. Read it before you accept; a judge will be measured against these labels.`);
  await acceptLabelsAsPerson(match[1], items.length, process.cwd(), person);
}

async function calibrateOne(loaded: LoadedSuite, judge: Judge, provider: ReturnType<typeof selection>) {
  const { calibrateJudge, recordCalibration } = await import("./eval/suiteJudgeCalibration.js");
  const labels = loaded.labelSets.get(judge.check.labels)!;
  const record = await calibrateJudge({ workspace: process.cwd(), provider, check: judge.check, labels, label: `${loaded.suite.suiteId}:${judge.task}` });
  // The record states what this run found; findCalibration recounts it from the judge sessions whenever it is used.
  return { task: judge.task, criterion: judge.criterion, labelSetSha256: labels.sha256, provenance: record.provenance, recordSha256: recordCalibration(process.cwd(), record), ...record.stated,
    passLabels: record.items.filter((item) => item.label === "pass").length };
}

function printCalibration(out: ReadonlyArray<Awaited<ReturnType<typeof calibrateOne>>>, rule: Record<string, number>, providerId: string): void {
  for (const judge of out) {
    console.log(`  ${text(judge.task)}/${text(judge.criterion)}: ${judge.calibrated ? chalk.green("calibrated") : chalk.yellow("not calibrated")}, agreement ${judge.agreements}/${judge.items} = ${judge.agreement.toFixed(3)} (95% interval ${judge.agreement95.lower.toFixed(3)} to ${judge.agreement95.upper.toFixed(3)}), kappa ${judge.kappa.toFixed(2)}`);
    console.log(chalk.gray(`    labels ${judge.labelSetSha256.slice(0, 16)} (${judge.provenance.status}); record ${judge.recordSha256.slice(0, 16)}; needs ${rule.minItems}+ items, ${rule.minPerLabel}+ of each label, agreement lower bound ${rule.minAgreementLower95}+, kappa ${rule.minKappa}+`));
  }
  if (providerId === "stub") console.log(chalk.gray("  stub judge: a fixed rule (the rubric's quoted phrase in the answer); this checks the calibration path, not a model."));
}

async function calibrateAction(suitePath: string, opts: CalibrateOptions, claim: SuiteClaim, person: PersonCheck): Promise<void> {
  const { loadEvalSuite } = await import("./eval/suiteLoader.js");
  const { CALIBRATION_RULE } = await import("./eval/suiteJudgeCalibration.js");
  if (process.env.AMC_NO_SIGN === "1") throw new Error("no-sign mode cannot calibrate a judge: the calibration record must be signed");
  const loaded = loadEvalSuite(suitePath);
  const provider = selection(opts);
  const judges: Judge[] = loaded.suite.tasks.flatMap((task) => task.criteria.flatMap((criterion) => criterion.checks.flatMap((check) => check.type === "llm_judge" ? [{ task: task.id, criterion: criterion.id, check }] : [])));
  if (judges.length === 0) throw new Error("the suite has no llm_judge checks to calibrate");
  if (opts.acceptLabels !== undefined) await acceptLabels(loaded, opts.acceptLabels, person);
  const out = [];
  for (const judge of judges) out.push(await calibrateOne(loaded, judge, provider));
  const result = { suiteId: loaded.suite.suiteId, provider, rule: CALIBRATION_RULE, judges: out };
  if (emitClaimResult(chalk.bold(`Judge calibration for ${text(loaded.suite.suiteId)} (${text(provider.providerId)}${provider.model ? `/${text(provider.model)}` : ""})`), result, claim("eval-suite:calibrate", provider.providerId), opts)) return;
  printCalibration(out, CALIBRATION_RULE, provider.providerId);
}

function rankInputs(paths: readonly string[], verify: (json: string) => { ok: boolean; legacy: boolean; problems: readonly string[] }) {
  return paths.map((path) => {
    const json = readFileSync(resolve(path), "utf8");
    const check = verify(json);
    // HP-36 third review: the reason first, the path bounded on its own, so a long path never hides why.
    if (!check.ok) throw new Error(`does not match its signed records (${check.problems.join(", ")}); an edited results file is never ranked: ${oneLineText(path, 120)}`);
    return { id: paths.filter((other) => basename(other) === basename(path)).length > 1 ? path : basename(path), results: JSON.parse(json) as EvalResults, legacy: check.legacy };
  });
}

function printRanking(ranking: readonly RankedVariant[], rule: string): void {
  for (const variant of ranking) {
    const arm = variant.variantId === undefined ? "" : `; variant ${text(variant.variantId)} (${variant.role})`;
    console.log(`  ${String(variant.rank).padStart(2)}. ${text(variant.id)}: ${variant.attemptsPassed}/${variant.attempts} attempts passed, ${variant.requiredPassed}/${variant.requiredTotal} required criteria, ${variant.optionalPassed} optional; time ${variant.timeMs === null ? "unknown" : `${variant.timeMs} ms`}${arm}${variant.tie ? chalk.yellow(` (tie: ${variant.tie})`) : ""}`);
    console.log(chalk.gray(`      variant digests (persona template and settings, per task): ${variant.recordedHarness.map((digest) => text(digest.slice(0, 12))).join(", ")}`));
  }
  console.log(chalk.gray(`  rule: ${rule}`));
}

async function rankAction(paths: readonly string[], opts: { json?: boolean }, claim: SuiteClaim): Promise<void> {
  const { verifyEvaluatedResults } = await import("./eval/evaluatorRecord.js");
  const { rankVariants, RANKING_RULE, TIE_TOLERANCE } = await import("./eval/variantRanking.js");
  if (process.env.AMC_NO_SIGN === "1") throw new Error("no-sign mode cannot rank: the results and verdicts it would check are not signed");
  const inputs = rankInputs(paths, (json) => verifyEvaluatedResults(process.cwd(), json));
  const outcome = rankVariants(inputs);
  // The claim follows the weakest provenance: any stub run makes the whole comparison a synthetic example.
  const providers = [...new Set(inputs.map((input) => input.results.provider.providerId))].sort();
  const result = { rule: RANKING_RULE, tolerance: TIE_TOLERANCE, timeBasis: "model+tool", providers, ...outcome };
  if (emitClaimResult(chalk.bold(`Ranking of ${inputs.length} variant(s)`), result, claim("eval-suite:rank", providers.includes("stub") ? "stub" : providers[0]), opts)) {
    if (outcome.status === "not-comparable") process.exitCode = 2;
    return;
  }
  if (providers.length > 1) console.log(chalk.yellow(`  providers differ across variants: ${providers.map(text).join(", ")}`));
  if (outcome.status === "not-comparable") {
    for (const item of outcome.differences) console.log(chalk.yellow(`  not comparable: ${text(item.variant)} against ${text(item.against)}: ${item.differences.map(text).join(", ")}`));
    console.log("  Variants are ranked only when they ran the same suite under the same grading conditions (docs/EVALUATOR.md).");
    process.exitCode = 2;
    return;
  }
  printRanking(outcome.ranking, RANKING_RULE);
  for (const line of describeOrdinary(outcome.ranking.map((variant) => inputs.find((input) => input.id === variant.id)!))) console.log(line);
}

export function registerEvalSuiteEvaluatorCommands(suite: Command, claim: SuiteClaim, person: PersonCheck = personConfirms): void {
  suite.command("calibrate")
    .description("Calibrate a suite's judge checks against their labelled sets; a judge is used only once calibrated")
    .argument("<suite>", "suite YAML (amc.eval-suite/v1)")
    .option("--provider <id>", "provider route for the judge: stub, or a configured provider id", "stub")
    .option("--model <model>", "model for the provider route")
    .option("--base-url <url>", "provider base URL override")
    .option("--credential <ref>", "credential reference for the provider")
    .option("--accept-labels <digest>", "as a person at a terminal, accept the labelled set with this sha256 before calibrating")
    .option("--json", "Output as JSON")
    .action(async (suitePath: string, opts: CalibrateOptions) => {
      try { await calibrateAction(suitePath, opts, claim, person); } catch (error) {
        if (isVaultLockedError(error)) throw error; // a person at a terminal is asked for the key store (src/vault/operatorContext.ts)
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
        console.error(chalk.red(`eval suite rank failed: ${oneLineText(error instanceof Error ? error.message : String(error), 600)}`));
        process.exitCode = 1;
      }
    });
}
