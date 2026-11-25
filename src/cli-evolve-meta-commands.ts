/**
 * `amc evolve meta` (HP-39): tune one shared persona across search packs and measure it on held-out packs, in an
 * evaluation workspace. Experimental and unproven. `amc evolve show <metaId>` and `amc evolve export <metaId>` read
 * its meta receipt. docs/AGENT_EVOLUTION.md, "Meta-evolve".
 */
import type { Command } from "commander";
import { existsSync, lstatSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import chalk from "chalk";
import { emitClaimResult } from "./cli/claimOutput.js";
import { readFileBounded } from "./utils/boundedRead.js";
import { oneLineText } from "./utils/terminalEscape.js";
import type { MetaReceiptBody } from "./evolve/evolveMeta.js";

interface MetaOptions { packs: string; holdoutPacks: string; safetySuite: string; personaFile?: string; preset?: string; candidateFile?: string[]; metaId?: string; provider: string; model?: string;
  baseUrl?: string; credential?: string; maxTokens?: string; maxSteps?: string; attempts: string; generations: string; population: string; json?: boolean }
type Failed = (command: string, error: unknown) => void;

const t = (value: unknown): string => oneLineText(String(value), 400);
const MAX_CANDIDATE_BYTES = 16 * 1024;
const EXPERIMENTAL = "Meta-evolve is experimental and unproven: it has never been run on real suites and no benefit of it has been measured.";
const list = (raw: string): string[] => raw.split(",").map((one) => one.trim()).filter((one) => one.length > 0).map((one) => resolve(one));

function printMeta(receipt: MetaReceiptBody): void {
  console.log(chalk.yellow(`  ${receipt.note}`));
  console.log(`  verdict: ${chalk.bold(receipt.verdict)} — ${t(receipt.reason)}`);
  console.log(`  candidates from: ${receipt.candidateSource}; pool of ${receipt.pool.length}; search packs ${receipt.searchPacks.map((pack) => t(pack.suiteId)).join(", ")}; held-out packs ${receipt.heldOutPacks.map((pack) => t(pack.suiteId)).join(", ")}`);
  const rate = (value: number | null) => value === null ? "-" : `${(value * 100).toFixed(1)}%`;
  if (receipt.search !== null) {
    console.log(chalk.gray(`  select (exploratory), mean over search packs: baseline ${rate(receipt.search.baselineMean)}`));
    for (const one of receipt.search.candidates) console.log(chalk.gray(`    ${one.personaDigest.slice(0, 12)} ${rate(one.mean)}`));
  }
  const h = receipt.heldOut;
  if (h !== null) console.log(`  held-out test, ${h.packs} pack(s): ${h.families} families, ${h.discordant} differ (${h.wins} better, ${h.losses} worse, ${h.ties} the same); sign test p ${h.pValue === null ? "n/a" : h.pValue.toFixed(4)} against ${receipt.rules.alpha}; regressed: ${h.regressions.length === 0 ? "none" : h.regressions.map(t).join(", ")}`);
  for (const loop of receipt.loops) console.log(chalk.gray(`  ${t(loop.loopId).padEnd(24)} ${loop.phase.padEnd(8)} ${loop.verdict}`));
  console.log(chalk.yellow(`  Same-user isolation. A meta result lands nowhere by itself: only a held-out pack loop with an IMPROVED receipt can be proposed, per agent, with amc evolve propose --meta-receipt.`));
}

function candidates(files: readonly string[] | undefined): string[] | undefined {
  if (files === undefined || files.length === 0) return undefined;
  return files.map((file) => {
    try { return readFileBounded(resolve(file), MAX_CANDIDATE_BYTES).toString("utf8"); }
    catch { throw new Error(`--candidate-file must be a plain file (not a link) of at most ${MAX_CANDIDATE_BYTES} bytes: ${file}`); }
  });
}

async function metaAction(opts: MetaOptions): Promise<void> {
  const { assertSqliteStore } = await import("./evolve/evolvePreflight.js");
  assertSqliteStore(process.cwd());
  if (!opts.json) console.error(chalk.yellow(EXPERIMENTAL));
  const { baselineOf, claimFor, providerOf, whole } = await import("./cli-evolve-commands.js");
  const { runEvolveMeta } = await import("./evolve/evolveMetaRun.js");
  const { randomBytes } = await import("node:crypto");
  const baseline = await baselineOf(opts);
  const metaId = opts.metaId ?? `meta-${randomBytes(4).toString("hex")}`;
  const given = candidates(opts.candidateFile);
  const out = await runEvolveMeta({ workspace: process.cwd(), metaId, searchSuitePaths: list(opts.packs), heldOutSuitePaths: list(opts.holdoutPacks), safetySuitePath: resolve(opts.safetySuite),
    baselinePersona: baseline.persona, basePreset: baseline.preset, provider: providerOf(opts), attempts: whole("--attempts", opts.attempts, 1, 10),
    generations: whole("--generations", opts.generations, 1, 8), population: whole("--population", opts.population, 1, 8), ...(given === undefined ? {} : { candidates: given }),
    onProgress: (line) => { if (!opts.json) console.error(chalk.gray(t(line))); } });
  if (emitClaimResult(chalk.bold(`Meta loop ${t(metaId)} (${t(opts.provider)}, experimental)`), { ...out.receipt, receiptPath: out.path }, claimFor("evolve:meta", opts.provider), opts)) return;
  printMeta(out.receipt);
  console.log(`  meta receipt: ${t(out.path)}`);
  console.log(`  next: amc evolve show ${t(metaId)}`);
}

/** `amc evolve show <id>` for a meta loop: verified first (every pack receipt, then the recomputed outcome). False when the id is not a meta loop here. */
export async function showMeta(id: string, opts: { json?: boolean }): Promise<boolean> {
  const { META_ID, metaReceiptPath, verifyMetaReceipt } = await import("./evolve/evolveMeta.js");
  if (!META_ID.test(id) || !existsSync(metaReceiptPath(process.cwd(), id))) return false;
  const { receiptPath } = await import("./evolve/evolveReceipt.js");
  if (existsSync(receiptPath(process.cwd(), id))) throw new Error(`${id} names both a meta loop and an evolve loop here; neither is shown`);
  const { receipt, problems } = await verifyMetaReceipt(process.cwd(), id);
  if (problems.length > 0) throw new Error(`the meta receipt of ${id} does not match its pack receipts, so do not rely on it: ${problems.join("; ")}`);
  const { claimFor } = await import("./cli-evolve-commands.js");
  if (emitClaimResult(chalk.bold(`Meta loop ${t(id)} (signature, pack receipts and outcome verified; experimental)`), receipt, claimFor("evolve:show", receipt.route.providerId), opts)) return true;
  printMeta(receipt);
  return true;
}

/** `amc evolve export <id>` for a meta loop: a verified copy of the meta receipt, never overwriting. False when the id is not a meta loop here. */
export async function exportMeta(id: string, opts: { out?: string }): Promise<boolean> {
  const { META_ID, metaReceiptPath, verifyMetaReceipt } = await import("./evolve/evolveMeta.js");
  if (!META_ID.test(id) || !existsSync(metaReceiptPath(process.cwd(), id))) return false;
  const { receipt, problems } = await verifyMetaReceipt(process.cwd(), id);
  if (problems.length > 0) throw new Error(`the meta receipt of ${id} does not match its pack receipts, so it is not exported: ${problems.join("; ")}`);
  const path = resolve(opts.out ?? `${id}.meta-receipt.json`);
  let taken = existsSync(path);
  try { taken ||= lstatSync(path).isSymbolicLink(); } catch { /* absent */ }
  if (taken) throw new Error(`${path} already exists; export never overwrites a file, so choose another --out`);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(receipt, null, 2)}\n`, { flag: "wx", mode: 0o600 });
  console.log(`Exported meta loop ${t(id)} (verdict ${receipt.verdict}, experimental; signature, pack receipts and outcome verified) to ${t(path)}.`);
  const tested = receipt.loops.filter((loop) => loop.phase === "test" && loop.verdict === "IMPROVED");
  if (receipt.verdict !== "IMPROVED" || tested.length === 0) { console.log("Nothing from it can be proposed: only an IMPROVED meta loop's IMPROVED held-out pack loops can."); return true; }
  console.log("To propose for an agent, export that agent's held-out pack loop and pass this file to amc evolve propose --meta-receipt:");
  for (const loop of tested) console.log(`  amc evolve export ${t(loop.loopId)}`);
  return true;
}

export function registerEvolveMetaCommand(evolve: Command, failed: Failed): void {
  evolve.command("meta").description("Experimental: tune one shared persona across search packs and measure it on held-out packs the search never saw")
    .requiredOption("--packs <files>", "search packs: comma-separated eval suite files (2-8)")
    .requiredOption("--holdout-packs <files>", "held-out packs: comma-separated eval suite files (1-8), never seen by the search")
    .requiredOption("--safety-suite <file>", "safety suite every candidate must pass in every pack (deterministic checks only)")
    .option("--persona-file <file>", "baseline persona text").option("--preset <id>", "take the baseline persona from this signed preset")
    .option("--candidate-file <file...>", "candidate personas given in place of the editor (skips the propose phase)")
    .option("--meta-id <id>", "name of the meta loop (rerun with the same name to continue one that stopped)")
    .option("--provider <id>", "provider route: stub, or a configured provider id", "stub").option("--model <model>", "model for the provider route")
    .option("--base-url <url>", "provider base URL override").option("--credential <ref>", "credential reference for the provider")
    .option("--max-tokens <n>", "output token limit per model request").option("--max-steps <n>", "max loop steps per attempt (default: each suite's)")
    .option("--attempts <n>", "attempts per case (1-10)", "1").option("--generations <n>", "editor generations per search pack (1-8)", "2").option("--population <n>", "candidates per generation (1-8)", "2")
    .option("--json", "print the meta receipt as JSON")
    .action(async (opts: MetaOptions) => { try { await metaAction(opts); } catch (error) { failed("meta", error); } });
}
