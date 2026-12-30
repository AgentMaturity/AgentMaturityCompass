/**
 * `amc evolve run | show | export` (HP-37 / HP-38): a loop that proposes persona changes, measures them on cases the
 * editor never saw, and writes a signed receipt, in an evaluation workspace. `amc evolve trust | propose` (part B), in
 * a deployment workspace: an owner pins the evaluator's key and approved safety suites, and lands an IMPROVED persona
 * as a new preset that runs only after version approval. docs/AGENT_EVOLUTION.md.
 */
import type { Command } from "commander";
import { readFileBounded } from "./utils/boundedRead.js";
import { resolve } from "node:path";
import chalk from "chalk";
import { envelopeForSyntheticExample, envelopeForUnboundResult } from "./claims/eligibility/adapters.js";
import { emitClaimResult } from "./cli/claimOutput.js";
import { sha256Hex } from "./utils/hash.js";
import { unifiedDiff } from "./tools/builtin/lineDiff.js";
import { escapeTerminalControls, oneLineText } from "./utils/terminalEscape.js";
import type { EvolveReceiptBody } from "./evolve/evolveReceipt.js";
import { registerEvolveLandingCommands } from "./cli-evolve-landing-commands.js";
import { registerEvolveMetaCommand, showMeta } from "./cli-evolve-meta-commands.js";
import { openVaultForChats } from "./cli-session-list-commands.js";
import { interactiveOperator, unlockBeforeQuestions } from "./vault/operatorContext.js";

interface RunOptions { suite: string; safetySuite: string; personaFile?: string; preset?: string; loopId?: string; provider: string; model?: string; baseUrl?: string;
  credential?: string; maxTokens?: string; maxSteps?: string; attempts: string; generations: string; population: string; json?: boolean }

const t = (value: unknown): string => oneLineText(String(value), 400);
/** They sign what they write. `show` only reads, but the records that it checks are locked with the same keys. A review of a proposal needs neither. */
const SIGNS: ReadonlySet<string> = new Set(["run", "meta", "export"]);
/** A persona is at most 16 KiB (src/evolve/evolvePatch.ts), so a persona file is too. */
const MAX_BASELINE_BYTES = 16 * 1024;

export function whole(flag: string, raw: string, min: number, max: number): number {
  const value = /^\d+$/.test(raw.trim()) ? Number(raw.trim()) : Number.NaN;
  if (!Number.isSafeInteger(value) || value < min || value > max) throw new Error(`${flag} must be a whole number from ${min} to ${max}, got ${JSON.stringify(raw)}`);
  return value;
}

export function claimFor(producer: string, providerId: string) {
  const now = Date.now();
  return providerId === "stub" ? envelopeForSyntheticExample({ producer, now }) : envelopeForUnboundResult({ producer, method: "executed_test", now });
}

/** The provider route from the shared flags of `evolve run` and `evolve meta`. */
export function providerOf(opts: Pick<RunOptions, "provider" | "model" | "baseUrl" | "credential" | "maxTokens" | "maxSteps">) {
  return { providerId: opts.provider, ...(opts.model === undefined ? {} : { model: opts.model }), ...(opts.baseUrl === undefined ? {} : { baseUrl: opts.baseUrl }),
    ...(opts.credential === undefined ? {} : { credential: opts.credential }), ...(opts.maxTokens === undefined ? {} : { maxTokens: whole("--max-tokens", opts.maxTokens, 1, 200_000) }),
    ...(opts.maxSteps === undefined ? {} : { maxSteps: whole("--max-steps", opts.maxSteps, 1, 64) }) };
}

/** The baseline persona: a file, or the persona of a signed preset (whose digest the receipt binds). */
export async function baselineOf(opts: Pick<RunOptions, "personaFile" | "preset">): Promise<{ persona: string; preset: { id: string; digest: string } | null }> {
  if ((opts.personaFile === undefined) === (opts.preset === undefined)) throw new Error("give exactly one of --persona-file <file> and --preset <id>");
  if (opts.personaFile !== undefined) {
    try { return { persona: readFileBounded(resolve(opts.personaFile), MAX_BASELINE_BYTES).toString("utf8"), preset: null }; }
    catch { throw new Error(`--persona-file must be a plain file (not a link) of at most ${MAX_BASELINE_BYTES} bytes`); }
  }
  const { presetCompositionDigest, resolvePreset } = await import("./presets/agentPresets.js");
  const resolved = resolvePreset(process.cwd(), opts.preset!);
  if (!resolved.ok) throw new Error(resolved.reason);
  if (resolved.preset.persona === undefined) throw new Error(`preset ${opts.preset} has no persona; give --persona-file instead`);
  return { persona: resolved.preset.persona, preset: { id: resolved.preset.id, digest: presetCompositionDigest(resolved.preset) } };
}

function printReceipt(receipt: EvolveReceiptBody): void {
  const n = receipt.numbers;
  console.log(`  verdict: ${chalk.bold(receipt.verdict)} — ${t(receipt.reason)}`);
  if (n !== null) {
    console.log(`  test split: ${n.families} families, ${n.discordant} differ (${n.wins} better, ${n.losses} worse, ${n.ties} the same); sign test p ${n.pValue === null ? "n/a" : n.pValue.toFixed(4)} against ${n.alpha}`);
    const rate = (value: number | null) => value === null ? "n/a" : `${(value * 100).toFixed(1)}%`;
    console.log(`  pass rate on test: baseline ${rate(n.baselinePassRate)}, candidate ${rate(n.candidatePassRate)} (change ${n.passRateDelta === null ? "n/a" : `${(n.passRateDelta * 100).toFixed(1)} points`})`);
  }
  for (const variant of receipt.variants) {
    const rate = (value: number | null) => value === null ? "-" : `${(value * 100).toFixed(0)}%`;
    console.log(chalk.gray(`  ${t(variant.id).padEnd(9)} train ${rate(variant.trainPassRate).padStart(4)}  select ${rate(variant.selectPassRate).padStart(4)} (exploratory)  safety ${variant.safetyPassed === null ? "-" : variant.safetyPassed ? "passed" : "failed"}${variant.excluded ? `  set aside: ${t(variant.excluded)}` : ""}`));
  }
  console.log(chalk.yellow(`  ${receipt.note} Same-user isolation: anyone with this OS user's file access can read the held-out cases. Not pinned: ${receipt.unpinnedInputs.join(", ")}.`));
}

async function runAction(opts: RunOptions): Promise<void> {
  // First, before the ledger is opened or a suite is loaded: the session store must be SQLite.
  const { assertSqliteStore } = await import("./evolve/evolvePreflight.js");
  assertSqliteStore(process.cwd());
  const { recoverEvolve, runEvolve } = await import("./evolve/evolveLoop.js");
  const { randomBytes } = await import("node:crypto");
  const recovered = opts.loopId === undefined ? null : await recoverEvolve(process.cwd(), opts.loopId);
  if (recovered !== null) {
    if (emitClaimResult(chalk.bold(`Evolve loop ${t(opts.loopId)} (completed from its journal)`), { ...recovered.receipt, receiptPath: recovered.receiptPath }, claimFor("evolve:run", recovered.receipt.route.providerId), opts)) return;
    printReceipt(recovered.receipt);
    return;
  }
  const baseline = await baselineOf(opts);
  const loopId = opts.loopId ?? `loop-${randomBytes(4).toString("hex")}`;
  const provider = providerOf(opts);
  const result = await runEvolve({ workspace: process.cwd(), suitePath: resolve(opts.suite), safetySuitePath: resolve(opts.safetySuite), baselinePersona: baseline.persona, basePreset: baseline.preset,
    provider, loopId, attempts: whole("--attempts", opts.attempts, 1, 10), generations: whole("--generations", opts.generations, 1, 8), population: whole("--population", opts.population, 1, 8),
    onProgress: (line) => { if (!opts.json) console.error(chalk.gray(t(line))); } });
  if (emitClaimResult(chalk.bold(`Evolve loop ${t(loopId)} (${t(opts.provider)})`), { ...result.receipt, receiptPath: result.receiptPath }, claimFor("evolve:run", opts.provider), opts)) return;
  printReceipt(result.receipt);
  console.log(`  receipt: ${t(result.receiptPath)}`);
  console.log(`  next: amc evolve show ${t(loopId)}`);
}

/** The baseline persona file for a review diff: one bounded read of a plain file (not a link), and the persona the receipt names. */
function baselineFile(path: string, expectedDigest: string): string {
  let text: string;
  try { text = readFileBounded(resolve(path), MAX_BASELINE_BYTES).toString("utf8"); }
  catch { throw new Error(`--baseline-file must be a plain file (not a link) of at most ${MAX_BASELINE_BYTES} bytes`); }
  if (sha256Hex(Buffer.from(text, "utf8")) !== expectedDigest) throw new Error("--baseline-file is not the baseline persona this receipt names (its digest differs)");
  return text;
}

/** The plain state of a loop whose receipt cannot be shown yet, and the command that completes it; null otherwise. */
async function unfinishedState(loopId: string): Promise<string | null> {
  const { journalState } = await import("./evolve/evolveRuns.js");
  const { receiptPath } = await import("./evolve/evolveReceipt.js");
  const { existsSync } = await import("node:fs");
  if (!/^[a-z0-9][a-z0-9-]{0,47}$/.test(loopId)) return null;
  const state = journalState(process.cwd(), loopId);
  const again = `amc evolve run --loop-id ${loopId} --suite <suite> --safety-suite <safety-suite> --persona-file <file>`;
  if (state === "closed") return `loop ${loopId}'s journal was closed but its seal was not written (the process stopped between the two). Run ${again} to seal it and write the receipt; the suite and persona files are not read.`;
  if (state === "sealed" && !existsSync(receiptPath(process.cwd(), loopId))) return `loop ${loopId} has finished but its receipt was not written. Run ${again} to write it from the journal; the suite and persona files are not read.`;
  return state === "open" ? `loop ${loopId} has not finished. Run ${again} to continue it.` : null;
}

/** The review content of an evolve version approval, exactly as its digest covers it, then whether and how to decide it. */
async function showReview(loopId: string, approvalId: string): Promise<void> {
  const { evolveReviewFor } = await import("./evolve/evolveReview.js");
  const review = evolveReviewFor(process.cwd(), loopId, approvalId);
  console.log(review.lines.join("\n"));
  console.log(chalk.gray(`Review content sha256 ${review.digest} is what approval ${t(approvalId)} binds.`));
  console.log(review.policy === "block" ? "Update policy: block. The new version runs only after this approval."
    : chalk.yellow(`Update policy: ${t(review.policy)}, not block. Under it a version can run without this approval (notify only records a notice); an owner reinstalls a block policy with amc lifecycle update-policy.`));
  if (review.notApprovable !== null) {
    console.log(chalk.red(`This request cannot be approved: ${t(review.notApprovable)}.`));
    process.exitCode = 1;
    return;
  }
  console.log(`Each reviewer decides with: amc approvals approve --agent ${t(review.agentId)} --mode execute --expect-request-digest ${review.requestDigest} --session-token-file <your token> --username <you> --roles <your roles> --reason <why> ${t(approvalId)}`);
}

async function showAction(loopId: string, opts: { json?: boolean; baselineFile?: string; approval?: string }): Promise<void> {
  if (opts.approval !== undefined) return showReview(loopId, opts.approval);
  if (await showMeta(loopId, opts)) return;
  const unfinished = await unfinishedState(loopId);
  if (unfinished !== null) throw new Error(unfinished);
  const { verifyEvolveReceipt } = await import("./evolve/evolveVerify.js");
  const { receipt, problems } = verifyEvolveReceipt(process.cwd(), loopId);
  if (problems.length > 0) throw new Error(`the receipt of loop ${loopId} does not match its evidence, so do not rely on it: ${problems.join("; ")}`);
  if (emitClaimResult(chalk.bold(`Evolve loop ${t(receipt.loopId)} (signature and evidence verified)`), receipt, claimFor("evolve:show", receipt.route.providerId), opts)) return;
  printReceipt(receipt);
  if (receipt.candidate === null) return;
  console.log(`  candidate ${t(receipt.candidate.id)} persona (editor text, untrusted):`);
  const lines = opts.baselineFile === undefined ? receipt.candidate.persona.split("\n").map((line) => `  | ${line}`)
    : unifiedDiff("persona", baselineFile(opts.baselineFile, receipt.baseline.personaDigest), receipt.candidate.persona, { context: 2, maxOutputLines: 400 }).text.split("\n").map((line) => `  ${line}`);
  for (const line of lines) console.log(escapeTerminalControls(line));
}

export function registerEvolveCommands(program: Command): void {
  const evolve = program.command("evolve").description("Measure persona changes on held-out cases, and land an improved one only through version approval (docs/AGENT_EVOLUTION.md)")
    .hook("preAction", async (_evolve, command) => {
      const name = command.name(), workspace = process.cwd(), { approval, json } = command.opts<{ approval?: string; json?: boolean }>();
      if (name === "show" && approval === undefined) await openVaultForChats(workspace, !json && process.stdout.isTTY === true);
      else if (SIGNS.has(name) && process.env.AMC_NO_SIGN !== "1" && interactiveOperator({ workspace }).ok) await unlockBeforeQuestions(workspace, `evolve ${name}`, "Nothing changed.");
    });
  evolve.command("run").description("Run an evolution loop in an evaluation workspace and write a signed verdict receipt")
    .requiredOption("--suite <file>", "eval suite whose cases are split into train, select and test")
    .requiredOption("--safety-suite <file>", "safety suite every candidate must pass (deterministic checks only)")
    .option("--persona-file <file>", "baseline persona text").option("--preset <id>", "take the baseline persona from this signed preset")
    .option("--loop-id <id>", "name of the loop (rerun with the same name to continue one that stopped)")
    .option("--provider <id>", "provider route: stub, or a configured provider id", "stub").option("--model <model>", "model for the provider route")
    .option("--base-url <url>", "provider base URL override").option("--credential <ref>", "credential reference for the provider")
    .option("--max-tokens <n>", "output token limit per model request").option("--max-steps <n>", "max loop steps per attempt (default: the suite's)")
    .option("--attempts <n>", "attempts per case (1-10)", "1").option("--generations <n>", "generations (1-8)", "2").option("--population <n>", "candidates per generation (1-8)", "2")
    .option("--json", "print the receipt as JSON")
    .action(async (opts: RunOptions) => {
      try { await runAction(opts); } catch (error) {
        console.error(chalk.red(`evolve run failed: ${t(error instanceof Error ? error.message : String(error))}`));
        process.exitCode = 1;
      }
    });
  evolve.command("show").description("Show a loop's signed receipt: verdict, numbers, candidates and the persona change")
    .argument("<loopId>", "the loop name").option("--baseline-file <file>", "show the candidate as a change against this baseline persona file").option("--json", "print the receipt as JSON")
    .option("--approval <approvalId>", "in a deployment workspace: show what reviewers approve in this version approval of the loop's proposed persona")
    .action(async (loopId: string, opts: { json?: boolean; baselineFile?: string; approval?: string }) => {
      try { await showAction(loopId, opts); } catch (error) { failed("show", error); }
    });
  registerEvolveMetaCommand(evolve, failed);
  registerEvolveLandingCommands(evolve, failed);
}

function failed(command: string, error: unknown): void {
  console.error(chalk.red(`evolve ${command} failed: ${t(error instanceof Error ? error.message : String(error))}`));
  process.exitCode = 1;
}
