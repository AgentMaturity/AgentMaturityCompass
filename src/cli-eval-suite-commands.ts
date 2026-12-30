/**
 * `amc eval suite run | baseline | compare` (SH-OBS-04): task suites against the governed native agent with graders,
 * pass@k, baselines and gates. Exit codes for compare: 0 pass, 1 fail, 2 inconclusive.
 */
import type { Command } from "commander";
import { lstatSync, readFileSync, writeFileSync } from "node:fs";
import { htmlPathRefusal, writeHtmlPage } from "./cli-eval-suite-html.js";
import { relative, resolve } from "node:path";
import chalk from "chalk";
import { envelopeForSyntheticExample, envelopeForUnboundResult } from "./claims/eligibility/adapters.js";
import { emitClaimResult, unverifiedClaim } from "./cli/claimOutput.js";
import { renderClaimLabel } from "./claims/eligibility/render.js";
import { sha256Hex } from "./utils/hash.js";
import { unlockBeforeQuestions } from "./vault/operatorContext.js";
import type { LoadedSuite } from "./eval/suiteLoader.js";
import type { LoadedVariant } from "./eval/variantFile.js";
import type { EvalResults } from "./eval/suiteRunner.js";
import { oneLineText } from "./utils/terminalEscape.js";
import { describeClaims, describeCriteria, describeEvaluation, registerEvalSuiteEvaluatorCommands } from "./cli-eval-suite-evaluator-commands.js";
import { describeByTag, describeExpected, describeJudgeUsage } from "./cli-eval-suite-lines.js";
import { registerValidate } from "./cli-eval-suite-validate.js";

export interface RunOptions { expectInputs?: string; expectEvaluator?: string; conversation?: boolean; approveConversation?: string; target?: string; provider?: string; model?: string; baseUrl?: string; credential?: string; attempts?: string; out?: string; html?: string; tasks?: string;
  judgeProvider?: string; judgeModel?: string; judgeBaseUrl?: string; judgeCredential?: string;
  agent?: string; unsafeUnconfinedGraders?: boolean; keepDirs?: boolean; maxSteps?: string; json?: boolean; fresh?: boolean; variant?: string }

/**
 * HL-48: what a stopped run prints. A provider-side failure: the message and the resume command, exit 3 (a partial run
 * is never a signed result). A credential that could not be used (R2): the message only, exit 1. Otherwise null.
 */
export function interruptionReport(error: unknown, suitePath: string, opts: RunOptions): { lines: string[]; exitCode: number } | null {
  if (!(error instanceof Error) || error.name !== "EvalRunInterrupted") return null;
  if ((error as { credential?: unknown }).credential !== null) return { lines: [chalk.red(t(error.message))], exitCode: 1 };
  return { lines: [chalk.yellow(t(error.message)), `to resume, run the same command again: ${t(resumeCommand(suitePath, opts))}`], exitCode: 3 };
}

/** HL-48: the command that resumes an interrupted run: the same suite and options, without --fresh. */
function resumeCommand(suitePath: string, opts: RunOptions): string {
  const valued: Array<[string, string | undefined]> = [["--provider", opts.provider], ["--model", opts.model], ["--base-url", opts.baseUrl], ["--credential", opts.credential],
    ["--judge-provider", opts.judgeProvider], ["--judge-model", opts.judgeModel], ["--judge-base-url", opts.judgeBaseUrl], ["--judge-credential", opts.judgeCredential],
    ["--expect-inputs", opts.expectInputs], ["--expect-evaluator", opts.expectEvaluator], ["--attempts", opts.attempts], ["--variant", opts.variant], ["--out", opts.out], ["--html", opts.html], ["--tasks", opts.tasks], ["--agent", opts.agent], ["--max-steps", opts.maxSteps]];
  const flags: Array<[string, boolean | undefined]> = [["--unsafe-unconfined-graders", opts.unsafeUnconfinedGraders], ["--keep-dirs", opts.keepDirs], ["--json", opts.json]];
  const quote = (value: string) => /^[\w./:@,=-]+$/.test(value) ? value : JSON.stringify(value);
  return ["amc eval suite run", quote(suitePath), ...valued.flatMap(([flag, value]) => value === undefined ? [] : [flag, quote(value)]),
    ...flags.flatMap(([flag, on]) => on === true ? [flag] : [])].join(" ");
}

/** A whole number within bounds, or a thrown error naming the flag: a typo must never run (and sign) a suite of crashed attempts. */
function parseBounded(flag: string, raw: string, min: number, max: number): number {
  const value = /^\d+$/.test(raw.trim()) ? Number(raw.trim()) : Number.NaN;
  if (!Number.isSafeInteger(value) || value < min || value > max) throw new Error(`${flag} must be an integer from ${min} to ${max}, got ${JSON.stringify(raw)}`);
  return value;
}

function suiteClaim(producer: string, providerId: unknown) {
  const now = Date.now();
  return providerId === "stub" ? envelopeForSyntheticExample({ producer, now })
    : envelopeForUnboundResult({ producer, method: "executed_test", now });
}

/** One line of text from a file, a session row or a model, safe to print: line breaks and tabs shown as escapes too. */
const t = (value: unknown): string => oneLineText(String(value), 400);

/** The provider a comparison's claim follows: the weaker of the baseline's and the results' (any stub, or unknown, wins). */
export function compareClaimProvider(baselineProvider: unknown, resultsProvider: unknown): unknown {
  if (baselineProvider === "stub" || resultsProvider === "stub") return "stub";
  return typeof baselineProvider === "string" && typeof resultsProvider === "string" ? resultsProvider : undefined;
}

/** HL-45: the judge's route from `--judge-*`, or undefined (judges run on the subject's route). The other judge flags need `--judge-provider`. */
function judgeSelection(opts: RunOptions): { providerId: string; model?: string; baseUrl?: string; credential?: string } | undefined {
  if (opts.judgeProvider === undefined) {
    if (opts.judgeModel !== undefined || opts.judgeBaseUrl !== undefined || opts.judgeCredential !== undefined) throw new Error("--judge-model, --judge-base-url and --judge-credential need --judge-provider");
    return undefined;
  }
  return { providerId: opts.judgeProvider, ...(opts.judgeModel === undefined ? {} : { model: opts.judgeModel }), ...(opts.judgeBaseUrl === undefined ? {} : { baseUrl: opts.judgeBaseUrl }),
    ...(opts.judgeCredential === undefined ? {} : { credential: opts.judgeCredential }) };
}

function runSelection(opts: RunOptions, loaded: LoadedSuite, attempts: number, maxSteps: number | undefined, variant: LoadedVariant | undefined) {
  const judge = judgeSelection(opts);
  return { workspace: process.cwd(), loaded, attempts, ...(judge === undefined ? {} : { judgeProvider: judge }),
    ...(variant === undefined ? {} : { variant, ...(variant.persona === undefined ? {} : { persona: variant.persona }) }),
    provider: { providerId: opts.provider ?? "stub", ...(opts.model === undefined ? {} : { model: opts.model }), ...(opts.baseUrl === undefined ? {} : { baseUrl: opts.baseUrl }),
      ...(opts.credential === undefined ? {} : { credential: opts.credential }), maxSteps: maxSteps ?? loaded.suite.defaults.maxSteps },
    ...(opts.agent === undefined ? {} : { agentId: opts.agent }), ...(opts.tasks === undefined ? {} : { taskIds: opts.tasks.split(",").map((id) => id.trim()).filter(Boolean) }),
    ...(opts.expectInputs === undefined ? {} : { expectedInputs: opts.expectInputs }),
    ...(opts.expectEvaluator === undefined ? {} : { expectedEvaluator: opts.expectEvaluator }),
    allowUnconfinedGraders: opts.unsafeUnconfinedGraders === true, keepDirs: opts.keepDirs === true, resume: true, fresh: opts.fresh === true, onProgress: (line: string) => { if (!opts.json) console.error(chalk.gray(t(line))); } };
}

function printRun(results: EvalResults, loaded: LoadedSuite, resultsSha256: string, out: string | undefined, judge?: { baseUrl?: string; credential?: string }): void {
  for (const task of results.tasks) {
    const atK = Object.entries(task.score.passAtK).map(([k, v]) => `${k} ${v.toFixed(2)}`).join("  ");
    const ci = task.score.wilson95 === null ? "n/a" : `${(task.score.wilson95.lower * 100).toFixed(1)}–${(task.score.wilson95.upper * 100).toFixed(1)}%`;
    console.log(`  ${t(task.taskId).padEnd(24)} ${String(task.score.passes).padStart(2)}/${task.score.attempts - task.score.errors} graded pass${task.score.errors ? `, ${task.score.errors} error(s) not graded` : ""}  95% CI ${ci}  ${atK}${describeExpected(loaded, task)}`);
    for (const attempt of task.attempts) for (const grader of attempt.graders) if (grader.status !== "pass") console.log(chalk.gray(`    #${attempt.attempt} ${grader.type} ${grader.status}: ${t(grader.detail.split("\n")[0] ?? "")}`));
    for (const line of describeCriteria(task.attempts)) console.log(line);
  }
  for (const line of describeEvaluation(results, loaded, judge)) console.log(line);
  const cost = results.summary.cost;
  console.log(`  planned ${results.tasks.length * results.attemptsPerTask} attempt(s) (${results.tasks.length} task(s) × ${results.attemptsPerTask}); ran ${results.summary.attempts}; graded ${results.summary.attempts - results.summary.errors}; ${results.summary.errors} error(s) neither pass nor fail`);
  console.log(`  pass rate ${results.summary.passRate === null ? "n/a" : (results.summary.passRate * 100).toFixed(1) + "%"} over ${results.summary.attempts - results.summary.errors} graded attempt(s)${results.summary.errors ? ` (${results.summary.errors} error(s) neither pass nor fail)` : ""}; task pass rate ${results.summary.taskPassRate === null ? "n/a" : (results.summary.taskPassRate * 100).toFixed(1) + "%"}`);
  for (const line of describeClaims(results.summary.claims)) console.log(line);
  for (const line of describeByTag(results.summary.byTag)) console.log(line);
  console.log(`  cost ${cost.complete && cost.attributedUsd !== null ? `$${cost.attributedUsd.toFixed(6)}` : `unavailable (${cost.unknownRequests} unknown requests)`}; latency p50 ${results.summary.latency.p50Ms ?? "n/a"} ms, p95 ${results.summary.latency.p95Ms ?? "n/a"} ms`);
  for (const line of describeJudgeUsage(results.summary.judge)) console.log(line);
  console.log(chalk.gray(`  results sha256 ${resultsSha256} recorded as EVAL_SUITE_RUN${out ? `; written to ${t(resolve(out))}` : ""}`));
  if (results.provider.providerId === "stub") console.log(chalk.gray("  stub provider: this run checks the grading path, not model quality."));
}

async function runAction(suitePath: string, opts: RunOptions): Promise<void> {
  const refused = htmlPathRefusal(opts.html, opts.out);
  if (refused !== null) throw new Error(refused);
  const { loadEvalSuite } = await import("./eval/suiteLoader.js");
  const { runEvalSuite } = await import("./eval/suiteRunner.js");
  const attempts = parseBounded("--attempts", opts.attempts ?? "1", 1, 10);
  const maxSteps = opts.maxSteps === undefined ? undefined : parseBounded("--max-steps", opts.maxSteps, 1, 1024);
  const loaded = loadEvalSuite(suitePath);
  const variant = opts.variant === undefined ? undefined : (await import("./eval/variantFile.js")).loadVariantFile(opts.variant);
  if (process.env.AMC_NO_SIGN !== "1") await unlockBeforeQuestions(process.cwd(), "eval suite run", "Nothing was run.");
  const { results, json, resultsSha256 } = await runEvalSuite(runSelection(opts, loaded, attempts, maxSteps, variant));
  if (opts.out !== undefined) writeFileSync(resolve(opts.out), json);
  const claim = suiteClaim("eval-suite:run", results.provider.providerId);
  if (opts.html !== undefined) {
    const { renderResultsHtml } = await import("./eval/resultsHtml.js");
    writeHtmlPage(opts.html, opts.out, renderResultsHtml(results, renderClaimLabel(claim).line));
  }
  const title = chalk.bold(`Eval suite ${t(results.suiteId)} run ${results.runId} (${t(results.provider.providerId)}${results.provider.model ? `/${t(results.provider.model)}` : ""}, ${attempts} attempt(s) per task)`);
  if (emitClaimResult(title, results, claim, opts)) return;
  printRun(results, loaded, resultsSha256, opts.out, judgeSelection(opts));
  if (opts.html !== undefined) console.log(chalk.gray(`  HTML page written to ${t(resolve(opts.html))}`));
}

function registerRun(suite: Command): void {
  suite
    .command("run")
    .description("Run every task of a suite N times through the governed native agent and grade each attempt")
    .argument("<suite>", "suite YAML, conversation JSON with --conversation, or @amc/practice")
    .option("--target <id>", "approved gateway target for @amc/practice or a separately reviewed conversation")
    .option("--conversation", "review a 2–8 turn JSON script with one text check or more per reply")
    .option("--approve-conversation <digest>", "run the reviewed script on the reviewed route and record its text results")
    .option("--provider <id>", "provider route: stub, or a configured provider id", "stub")
    .option("--model <model>", "model for the provider route")
    .option("--base-url <url>", "provider base URL override")
    .option("--credential <ref>", "credential reference for the provider")
    .option("--judge-provider <id>", "provider route model-judged checks run on (default: the run's provider)")
    .option("--judge-model <model>", "model for the judge route")
    .option("--judge-base-url <url>", "base URL for the judge route")
    .option("--judge-credential <ref>", "credential reference for the judge route")
    .option("--attempts <n>", "attempts per task (1-10); pass@1..n are reported", "1")
    .option("--variant <file>", "run as one arm of a comparison: YAML or JSON { id, role, personaFile?, switches? } (docs/EVAL_SUITES.md)")
    .option("--out <path>", "write the results JSON here (amc.eval-results/v1)")
    .option("--html <path>", "also write a self-contained HTML page of the results to a new file (its folder must exist; an existing path or the --out file is refused before the run)")
    .option("--tasks <ids>", "comma-separated task ids to run")
    .option("--agent <agentId>", "agent id the eval sessions run under", "eval-suite")
    .option("--max-steps <n>", "max loop steps per attempt (default: the suite's)")
    .option("--unsafe-unconfined-graders", "run script/tests graders WITHOUT an OS sandbox when none is available (recorded as confined:false)")
    .option("--expect-evaluator <sha256>", "require this evaluator digest before starting, resuming or signing results")
    .option("--expect-inputs <sha256>", "require this digest of the suite and selected task file names and bytes before starting")
    .option("--keep-dirs", "keep attempt directories under workspace/output/amc-eval/<runId>")
    .option("--fresh", "start an interrupted run over instead of resuming it (its settled attempts are kept aside under .amc/eval/runs)")
    .option("--json", "print the results JSON")
    .action(async (suitePath: string, opts: RunOptions, command: Command) => {
      if (opts.conversation || opts.approveConversation !== undefined) {
        const allowed = ["conversation", "approveConversation", "json", ...(opts.target === undefined ? ["provider", "model"] : ["target"])];
        if (!opts.conversation || suitePath === "@amc/practice" || Object.keys(opts).some(key =>
            !allowed.includes(key) && command.getOptionValueSource(key) !== "default"))
          throw new Error("Use --conversation on a JSON file, with either a native provider and model or one registered --target. Remove other overrides.");
        const { runConversation } = await import("./eval/conversation.js");
        const { loadTrustContext } = await import("./trust/trustContext.js");
        const selection = opts.target === undefined ? opts : { target: opts.target, approveConversation: opts.approveConversation };
        const data = await runConversation(process.cwd(), loadTrustContext(), suitePath, selection);
        if (data.phase === "review") {
          const label = envelopeForUnboundResult({ producer: "eval-conversation:review", method: "executed_test", now: Date.now() });
          if (!emitClaimResult(`Review ${data.turns} scripted turns for ${t(data.model)} via ${t(data.destination)}. No messages sent.`, data, label, opts)) {
            console.log(`File SHA-256  ${data.suiteDigest}`);
            if (data.systemPrompt) console.log(`System instruction  ${data.systemPrompt}`);
            console.log("The same route receives the earlier messages. AMC offers no tools. Your workspace records the conversation.");
            console.log("Check the file for private data. Your provider may charge for every turn. A remote agent may act on what you send.");
            console.log("AMC sends at most one request per turn. Messages already sent cannot be recalled.");
            if (data.modelCheck === "provider-label") console.log("Each reply must report the exact model ID. AMC cannot check the model weights.");
            if (data.revokeCommand) console.log(`Stop future turns with ${data.revokeCommand}`);
            console.log(`To run it, repeat this command with --approve-conversation ${data.reviewDigest}`);
          }
          return;
        }
        const { envelopeForExecutedTest } = await import("./claims/eligibility/adapters/results.js");
        const producer = "eval-conversation";
        const claim = data.tier === "SELF_REPORTED" ? envelopeForSyntheticExample({ producer, now: data.at }) :
          envelopeForExecutedTest({ producer, now: data.at, measured: data.turns, result: data.turns === data.matched ? "pass" : "fail",
            sealVerified: true, evidenceRefs: [data.eventId] });
        emitClaimResult(`${data.matched} of ${data.turns} replies matched the text rules. Check the facts separately. Record ${data.eventId}`,
          data, claim, opts);
        return;
      }
      if (suitePath === "@amc/practice" || opts.target !== undefined) {
        if (suitePath !== "@amc/practice" || !opts.target || Object.keys(opts).some(key =>
            !["target", "json"].includes(key) && command.getOptionValueSource(key) !== "default"))
          throw new Error("Use amc eval suite run @amc/practice --target <id> with optional --json and no overrides.");
        const { runTarget } = await import("./targets/runTarget.js");
        const { loadTrustContext } = await import("./trust/trustContext.js");
        const result = await runTarget(process.cwd(), loadTrustContext(), opts.target);
        const { practiceClaim } = await import("./diagnostic/practice/receipts.js");
        const title = result.checks.some(row => row.reason === "format")
          ? "AMC could not read the reply. No decisions were graded. This attempt stays in your practice history."
          : `${result.matched}/10 practice decisions matched. ${result.drift} changed from correct to incorrect. This measures only the fictional inbox exercise.`;
        emitClaimResult(title, result, practiceClaim(result), opts);
        return;
      }
      try { await runAction(suitePath, opts); } catch (error) {
        const stop = interruptionReport(error, suitePath, opts);
        if (stop !== null) { for (const line of stop.lines) console.error(line); process.exitCode = stop.exitCode; return; }
        console.error(chalk.red(`eval suite run failed: ${t(error instanceof Error ? error.message : String(error))}`));
        process.exitCode = 1;
      }
    });
}

async function baselineAction(resultsPath: string, opts: { out: string }): Promise<void> {
  const { baselineFromResults, recordBaseline, recordedDigests } = await import("./eval/suiteCompare.js");
  if (process.env.AMC_NO_SIGN === "1") throw new Error("no-sign mode cannot build a baseline: the run digest it would check is not signed");
  const resultsJson = readFileSync(resolve(resultsPath), "utf8");
  const recorded = recordedDigests(process.cwd());
  // An edited results file must not be laundered into a signed baseline that every later run is gated against.
  if (!recorded.runs.has(sha256Hex(resultsJson))) throw new Error("results file digest is not a recorded EVAL_SUITE_RUN in this workspace's verified ledger (edited, or from another workspace); a baseline is only built from a recorded run");
  // HP-36 third review: the same verifier rank uses (run and evaluator seals, every signed verdict) admits the source.
  const { verifyEvaluatedResults } = await import("./eval/evaluatorRecord.js");
  const check = verifyEvaluatedResults(process.cwd(), resultsJson);
  if (!check.ok) throw new Error(`results file does not match its signed records (${check.problems.join(", ")}); a baseline is only built from a verified run`);
  const baseline = baselineFromResults(resultsJson);
  const json = JSON.stringify(baseline, null, 2);
  const digest = sha256Hex(json);
  if (!recorded.baselines.has(digest)) await unlockBeforeQuestions(process.cwd(), "eval suite baseline", "Nothing was written.");
  // File first, then the record; recording is idempotent, so a retry after a failed write never hits a duplicate session id.
  writeFileSync(resolve(opts.out), json);
  if (!recorded.baselines.has(digest)) recordBaseline(process.cwd(), baseline, digest);
  console.log(chalk.green(`Wrote ${t(resolve(opts.out))} (${Object.keys(baseline.tasks).length} task(s) from run ${t(baseline.fromRunId)}${recorded.baselines.has(digest) ? "; digest already recorded" : ""})`));
}

function registerBaseline(suite: Command): void {
  suite
    .command("baseline")
    .description("Reduce a recorded results file to a baseline and record its digest in the ledger")
    .argument("<results>", "results JSON from `eval suite run --out` (its digest must be a recorded EVAL_SUITE_RUN)")
    .requiredOption("--out <path>", "baseline JSON to write (amc.eval-baseline/v1)")
    .action(async (resultsPath: string, opts: { out: string }) => {
      try { await baselineAction(resultsPath, opts); } catch (error) {
        console.error(chalk.red(`eval suite baseline failed: ${t(error instanceof Error ? error.message : String(error))}`));
        process.exitCode = 1;
      }
    });
}

async function compareAction(baselinePath: string, resultsPath: string, opts: { gate?: string; json?: boolean }): Promise<void> {
  const { compareResults, gateSchema, recordedDigests } = await import("./eval/suiteCompare.js");
  if (process.env.AMC_NO_SIGN === "1") throw new Error("no-sign mode cannot gate: the digests it would check are not signed");
  const baselineJson = readFileSync(resolve(baselinePath), "utf8");
  const resultsJson = readFileSync(resolve(resultsPath), "utf8");
  const gate = gateSchema.parse(opts.gate === undefined ? {} : JSON.parse(readFileSync(resolve(opts.gate), "utf8")));
  const recorded = recordedDigests(process.cwd());
  const { verifyEvaluatedResults } = await import("./eval/evaluatorRecord.js");
  const check = verifyEvaluatedResults(process.cwd(), resultsJson);
  const compared = compareResults({ baselineJson, resultsJson, gate, recorded });
  // HP-36 third review: results the verifier rank uses does not admit never decide a gate.
  const verdict = check.ok ? compared : { ...compared, status: "inconclusive" as const, reasons: [`results file does not match its signed records (${check.problems.join(", ")})`, ...compared.reasons] };
  const resultsRecorded = recorded.runs.has(sha256Hex(resultsJson));
  const currentProvider = resultsRecorded ? (JSON.parse(resultsJson) as { provider?: { providerId?: unknown } }).provider?.providerId : undefined;
  // An unrecorded results file has no provenance at all (an unbound claim, as before); otherwise the weaker side decides.
  const providerId = resultsRecorded ? compareClaimProvider((JSON.parse(baselineJson) as { providerId?: unknown }).providerId, currentProvider) : undefined;
  const result = { ...verdict, gate, recorded: { results: resultsRecorded, baseline: recorded.baselines.has(sha256Hex(baselineJson)) } };
  const colour = verdict.status === "pass" ? chalk.green : verdict.status === "fail" ? chalk.red : chalk.yellow;
  if (!emitClaimResult(colour(`Eval gate ${verdict.status.toUpperCase()}`), result, suiteClaim("eval-suite:compare", providerId), opts)) {
    console.log(`  pass rate baseline ${verdict.passRate.baseline === null ? "n/a" : (verdict.passRate.baseline * 100).toFixed(1) + "%"} -> current ${verdict.passRate.current === null ? "n/a" : (verdict.passRate.current * 100).toFixed(1) + "%"}; regressed ${verdict.regressedTasks.length}, improved ${verdict.improvedTasks.length}${verdict.costRatio === null ? "" : `; cost ratio ${verdict.costRatio.toFixed(3)}`}`);
    if (verdict.gradingEquivalence === "unknown") console.log(chalk.gray("  grading conditions: unknown for at least one side (the reason below names which)"));
    for (const reason of verdict.reasons) console.log(`  - ${t(reason)}`);
  }
  process.exitCode = verdict.status === "pass" ? 0 : verdict.status === "fail" ? 1 : 2;
}

function registerCompare(suite: Command): void {
  suite
    .command("compare")
    .description("Gate a results file against a baseline: pass (0), fail (1) or inconclusive (2)")
    .argument("<baseline>", "baseline JSON")
    .argument("<results>", "results JSON")
    .option("--gate <path>", "gate JSON { minPassRate?, maxRegressedTasks, minAttemptsPerTask, requireSameSuite, maxCostIncreaseRatio? }")
    .option("--json", "Output as JSON")
    .action(async (baselinePath: string, resultsPath: string, opts: { gate?: string; json?: boolean }) => {
      try { await compareAction(baselinePath, resultsPath, opts); } catch (error) {
        console.error(chalk.red(`eval suite compare failed: ${t(error instanceof Error ? error.message : String(error))}`));
        process.exitCode = 2;
      }
    });
}

export function registerEvalSuiteCommands(program: Command): void {
  // The real CLI creates `eval` first (src/cli.ts); a host that registers the late-stage commands on a bare program gets the group here.
  const evalGroup = program.commands.find((command) => command.name() === "eval") ?? program.command("eval").description("Eval interop import and coverage status");
  evalGroup.command("channel <runId>").description("Check a signed voice import or text conversation within one channel")
    .requiredOption("--channel <name>", "voice or text").option("--json", "JSON output")
    .action(async (runId: string, opts: { channel: string; json?: boolean }) => {
      const { channelResult } = await import("./eval/channelResult.js");
      const { loadTrustContext } = await import("./trust/trustContext.js");
      const { envelopeForExecutedTest } = await import("./claims/eligibility/adapters/results.js");
      const data = channelResult(process.cwd(), loadTrustContext(), runId, opts.channel);
      const producer = "eval:channel";
      if (data.score) {
        const { matched, total } = data.score;
        const claim = envelopeForExecutedTest({ producer, now: data.at, measured: total,
          result: matched === total ? "pass" : "fail", sealVerified: true, evidenceRefs: [data.eventId] });
        emitClaimResult(`${matched} of ${total} text replies matched. Check the facts separately.`, data, claim, opts);
      } else {
        const title = data.status === "wrong-channel" ? "This result belongs to another channel. No score."
          : data.status === "example" ? "Simulated text replies. No score."
            : "Voice transcript imported. Delivery unverified. Voice quality unscored.";
        const label = data.status === "example" ? envelopeForSyntheticExample({ producer, now: Date.now() })
          : unverifiedClaim(producer, data.status === "unscored" ? data.turns : 0);
        emitClaimResult(title, data, label, opts);
      }
    });
  const suite = evalGroup.command("suite").description("Task suites run against the native agent: graders, pass@k, baselines and gates");
  registerRun(suite);
  registerEvalSuiteEvaluatorCommands(suite, suiteClaim);
  registerBaseline(suite);
  registerCompare(suite);
  registerVerify(suite);
  registerValidate(suite);
}

/** HL-47 (b): 0 when everything checked re-derives, 1 on any difference or signature problem, 2 when nothing was verifiable. */
async function verifyAction(paths: readonly string[], opts: { all?: boolean }): Promise<void> {
  const { ledgerRuns, storedResultFiles, verifyResultsFile } = await import("./eval/resultsVerify.js");
  const workspace = process.cwd();
  // R2: an argument that is a symbolic link is refused (exit 2); --all skips and names links at every level.
  const linked = paths.map((path) => resolve(path)).filter((path) => lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink() === true);
  if (linked.length > 0) {
    for (const path of linked) console.error(`${t(relative(workspace, path) || path)} is a symbolic link; verify reads results files only directly`);
    process.exitCode = 2;
    return;
  }
  const walk = opts.all === true ? storedResultFiles(workspace) : { files: [], skipped: [] };
  for (const path of walk.skipped) console.log(`${t(relative(workspace, path) || path)}: skipped, a symbolic link`);
  const files = [...paths.map((path) => resolve(path)), ...walk.files];
  const checks = [...new Set(files)].map((path) => verifyResultsFile(workspace, path));
  let failed = false;
  for (const check of checks) {
    failed ||= check.problems.length > 0;
    console.log(`${t(relative(workspace, check.path) || check.path)}: ${check.problems.length === 0 ? "re-derives" : `does not verify: ${t(check.problems.join(", "))}`}`);
  }
  const runs = opts.all === true ? ledgerRuns(workspace) : [];
  const stored = new Set(checks.map((check) => check.runId));
  for (const run of runs) {
    failed ||= run.status === "mismatch";
    console.log(`run ${t(run.runId)}: ${t(run.detail)}${run.status === "mismatch" ? "" : stored.has(run.runId) ? "" : "; results file not stored"}`);
  }
  if (checks.length === 0 && runs.length === 0) { console.error("nothing to verify: no results file given and no recorded eval suite run"); process.exitCode = 2; return; }
  if (failed) process.exitCode = 1;
}

function registerVerify(suite: Command): void {
  suite
    .command("verify")
    .description("Re-derive every verdict, score and summary number of results files and check their signed rows")
    .argument("[results...]", "results JSON files (amc.eval-results/v1)")
    .option("--all", "also every stored results file and every recorded run, recounted from its signed rows")
    .action(async (paths: string[], opts: { all?: boolean }) => {
      try { await verifyAction(paths, opts); } catch (error) {
        console.error(chalk.red(`eval suite verify failed: ${t(error instanceof Error ? error.message : String(error))}`));
        process.exitCode = 1;
      }
    });
}
