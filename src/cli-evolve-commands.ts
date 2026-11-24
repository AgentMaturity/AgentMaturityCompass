/**
 * `amc evolve run | show` (HP-37 / HP-38): a loop that proposes persona changes, measures them on cases the editor never
 * saw, and writes a signed receipt. It changes nothing any agent runs; landing a persona comes in a later release.
 * docs/AGENT_EVOLUTION.md.
 */
import type { Command } from "commander";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import chalk from "chalk";
import { envelopeForSyntheticExample, envelopeForUnboundResult } from "./claims/eligibility/adapters.js";
import { emitClaimResult } from "./cli/claimOutput.js";
import { escapeTerminalControls, oneLineText } from "./utils/terminalEscape.js";
import type { EvolveReceiptBody } from "./evolve/evolveReceipt.js";

interface RunOptions { suite: string; safetySuite: string; personaFile?: string; preset?: string; loopId?: string; provider: string; model?: string; baseUrl?: string;
  credential?: string; maxTokens?: string; maxSteps?: string; attempts: string; generations: string; population: string; json?: boolean }

const t = (value: unknown): string => oneLineText(String(value), 400);

function whole(flag: string, raw: string, min: number, max: number): number {
  const value = /^\d+$/.test(raw.trim()) ? Number(raw.trim()) : Number.NaN;
  if (!Number.isSafeInteger(value) || value < min || value > max) throw new Error(`${flag} must be a whole number from ${min} to ${max}, got ${JSON.stringify(raw)}`);
  return value;
}

function claimFor(producer: string, providerId: string) {
  const now = Date.now();
  return providerId === "stub" ? envelopeForSyntheticExample({ producer, now }) : envelopeForUnboundResult({ producer, method: "executed_test", now });
}

/** The baseline persona: a file, or the persona of a signed preset (whose digest the receipt binds). */
async function baselineOf(opts: RunOptions): Promise<{ persona: string; preset: { id: string; digest: string } | null }> {
  if ((opts.personaFile === undefined) === (opts.preset === undefined)) throw new Error("give exactly one of --persona-file <file> and --preset <id>");
  if (opts.personaFile !== undefined) return { persona: readFileSync(resolve(opts.personaFile), "utf8"), preset: null };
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
  console.log(chalk.yellow(`  ${receipt.note} Same-user isolation: anyone with this OS user's file access can read the held-out cases.`));
}

async function runAction(opts: RunOptions): Promise<void> {
  const { runEvolve } = await import("./evolve/evolveLoop.js");
  const { randomBytes } = await import("node:crypto");
  const baseline = await baselineOf(opts);
  const loopId = opts.loopId ?? `loop-${randomBytes(4).toString("hex")}`;
  const provider = { providerId: opts.provider, ...(opts.model === undefined ? {} : { model: opts.model }), ...(opts.baseUrl === undefined ? {} : { baseUrl: opts.baseUrl }),
    ...(opts.credential === undefined ? {} : { credential: opts.credential }), ...(opts.maxTokens === undefined ? {} : { maxTokens: whole("--max-tokens", opts.maxTokens, 1, 200_000) }),
    ...(opts.maxSteps === undefined ? {} : { maxSteps: whole("--max-steps", opts.maxSteps, 1, 64) }) };
  const result = await runEvolve({ workspace: process.cwd(), suitePath: resolve(opts.suite), safetySuitePath: resolve(opts.safetySuite), baselinePersona: baseline.persona, basePreset: baseline.preset,
    provider, loopId, attempts: whole("--attempts", opts.attempts, 1, 10), generations: whole("--generations", opts.generations, 1, 8), population: whole("--population", opts.population, 1, 8),
    onProgress: (line) => { if (!opts.json) console.error(chalk.gray(t(line))); } });
  if (emitClaimResult(chalk.bold(`Evolve loop ${t(loopId)} (${t(opts.provider)})`), { ...result.receipt, receiptPath: result.receiptPath }, claimFor("evolve:run", opts.provider), opts)) return;
  printReceipt(result.receipt);
  console.log(`  receipt: ${t(result.receiptPath)}`);
  console.log(`  next: amc evolve show ${t(loopId)}`);
}

/** Line-by-line persona change for the reviewer: removed lines with `-`, added with `+`; every line escaped for the terminal. */
function personaDiff(before: string, after: string): string[] {
  const old = before.split("\n"), now = after.split("\n");
  return [...old.filter((line) => !now.includes(line)).map((line) => `  - ${escapeTerminalControls(line)}`), ...now.filter((line) => !old.includes(line)).map((line) => `  + ${escapeTerminalControls(line)}`)];
}

async function showAction(loopId: string, opts: { json?: boolean; baselineFile?: string }): Promise<void> {
  const { readReceipt } = await import("./evolve/evolveReceipt.js");
  const { receipt, signatureValid } = readReceipt(process.cwd(), loopId);
  if (!signatureValid) throw new Error(`the receipt of loop ${loopId} does not verify (edited, or signed by another workspace); do not rely on it`);
  if (emitClaimResult(chalk.bold(`Evolve loop ${t(receipt.loopId)} (signature verified)`), receipt, claimFor("evolve:show", receipt.route.providerId), opts)) return;
  printReceipt(receipt);
  if (receipt.candidate !== null) {
    console.log(`  candidate ${t(receipt.candidate.id)} persona (editor text, untrusted):`);
    const lines = opts.baselineFile === undefined ? receipt.candidate.persona.split("\n").map((line) => `  | ${escapeTerminalControls(line)}`)
      : personaDiff(readFileSync(resolve(opts.baselineFile), "utf8"), receipt.candidate.persona);
    for (const line of lines) console.log(line);
  }
}

export function registerEvolveCommands(program: Command): void {
  const evolve = program.command("evolve").description("Propose persona changes and measure them on held-out cases (no change lands; docs/AGENT_EVOLUTION.md)");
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
    .action(async (loopId: string, opts: { json?: boolean; baselineFile?: string }) => {
      try { await showAction(loopId, opts); } catch (error) {
        console.error(chalk.red(`evolve show failed: ${t(error instanceof Error ? error.message : String(error))}`));
        process.exitCode = 1;
      }
    });
}
