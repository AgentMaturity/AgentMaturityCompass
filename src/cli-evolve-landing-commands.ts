/**
 * `amc evolve export | trust | propose` (HP-37 part B): moving an IMPROVED persona from the evaluation workspace to a
 * deployment workspace, where it lands only through version approval. docs/AGENT_EVOLUTION.md, "Landing a persona".
 */
import type { Command } from "commander";
import chalk from "chalk";
import { escapeTerminalControls, oneLineText } from "./utils/terminalEscape.js";

const t = (value: unknown): string => oneLineText(String(value), 400);
type Failed = (command: string, error: unknown) => void;
const ACCEPT_HELP = "accept evolve pins and proposals this machine has no rollback record of (see amc evolve trust list)";

async function exportAction(loopId: string, opts: { out?: string }): Promise<void> {
  const { exportMeta } = await import("./cli-evolve-meta-commands.js");
  if (await exportMeta(loopId, opts)) return;
  const { exportBundle } = await import("./evolve/evolveBundle.js");
  const out = exportBundle(process.cwd(), loopId, opts.out);
  console.log(`Exported loop ${t(loopId)} (verdict ${t(out.receipt.verdict)}, signature and evidence verified) to ${t(out.path)}.`);
  console.log(`Evaluator key: ${t(out.keyPath)} (fingerprint ${out.fingerprint}).`);
  if (out.personaPath !== null) console.log(`Candidate persona, exactly as measured (for amc evolve propose --persona): ${t(out.personaPath)}`);
  console.log("In the deployment workspace an owner pins that key once (amc evolve trust add --evaluator-key <file>), after comparing its fingerprint over a channel they trust; a key that travels with the bundle proves nothing by itself.");
}

interface TrustOptions { evaluatorKey?: string; safetySuite?: string; sessionTokenFile: string; acceptUnanchoredTrust?: boolean }

async function trustAction(change: "add" | "remove", opts: TrustOptions): Promise<void> {
  if ((opts.evaluatorKey === undefined) === (opts.safetySuite === undefined)) throw new Error("give exactly one of --evaluator-key and --safety-suite");
  const kind = opts.evaluatorKey !== undefined ? "evaluator-key" as const : "safety-suite" as const;
  const value = (opts.evaluatorKey ?? opts.safetySuite)!;
  const { changeTrust } = await import("./evolve/evolveTrust.js");
  const id = changeTrust(process.cwd(), opts.sessionTokenFile, change === "add" ? { change, kind, file: value } : { change, kind, id: value }, { acceptUnanchored: opts.acceptUnanchoredTrust === true });
  console.log(`${change === "add" ? "Pinned" : "Removed"} ${kind} ${id}.`);
}

const ANCHOR_TEXT = { anchored: "Rollback check: this machine's record matches these entries.", unanchored: "Rollback not checkable here: this machine has no record of this workspace's evolve entries." } as const;

async function listAction(opts: { json?: boolean }): Promise<void> {
  const { evolveState } = await import("./evolve/evolveTrust.js");
  const state = evolveState(process.cwd());
  const entries = [...state.keys.values(), ...state.suites.values()].map(({ value: _value, ...entry }) => entry);
  if (opts.json) { console.log(escapeTerminalControls(JSON.stringify({ entries, anchor: state.anchor, ignored: state.ignored }, null, 2))); return; }
  console.log(state.anchor.state === "rolled-back" ? chalk.red(`Rollback detected: ${t(state.anchor.reason)}`) : ANCHOR_TEXT[state.anchor.state]);
  for (const line of state.ignored) console.log(chalk.yellow(t(line)));
  if (entries.length === 0) { console.log("Nothing pinned: no evaluator key and no safety suite. amc evolve propose refuses every receipt until an owner pins both."); return; }
  for (const entry of entries) console.log(`${entry.kind.padEnd(13)} ${entry.id}  added by ${t(entry.addedBy)} at ${new Date(entry.at).toISOString()}`);
}

interface ProposeOptions { receipt: string; persona: string; agent: string; preset?: string; sessionTokenFile: string; acceptUnanchoredTrust?: boolean; metaReceipt?: string }

async function proposeAction(opts: ProposeOptions): Promise<void> {
  const { proposeEvolved } = await import("./evolve/evolvePropose.js");
  const { record, resumed, receipt } = await proposeEvolved({ workspace: process.cwd(), bundlePath: opts.receipt, personaPath: opts.persona, agentId: opts.agent,
    ...(opts.preset === undefined ? {} : { presetId: opts.preset }), ...(opts.metaReceipt === undefined ? {} : { metaReceiptPath: opts.metaReceipt }), sessionTokenFile: opts.sessionTokenFile, acceptUnanchored: opts.acceptUnanchoredTrust === true });
  const agent = t(record.agentId), preset = t(record.derivedPreset.id);
  console.log(`${resumed ? "Completed the earlier proposal" : "Proposed"}: preset ${preset} carries the persona loop ${t(record.loopId)} measured (verdict ${receipt.verdict}, isolation ${t(receipt.isolation)}).`);
  console.log(chalk.yellow(t(receipt.note)));
  console.log("It is a new version. While the update policy stays block, it is refused until a quorum approves it (under notify it would run with only a notice). Next:");
  console.log(`  1. amc --agent ${agent} agent-loop run --preset ${preset} "<a short task>"   (refused; this records the new version)`);
  console.log(`  2. amc lifecycle update-status --agent ${agent} --request <session id from step 1> --session-token-file <owner token>`);
  console.log(`  3. amc evolve show ${t(record.loopId)} --approval <approval id from step 2>   (what reviewers approve)`);
  console.log("  4. each reviewer: amc approvals approve --mode execute --expect-request-digest <digest> ... (amc approvals login first)");
}

export function registerEvolveLandingCommands(evolve: Command, failed: Failed): void {
  evolve.command("export").description("In the evaluation workspace: write a loop's signed evidence bundle for amc evolve propose")
    .argument("<loopId>", "the loop name").option("--out <file>", "bundle file (default .amc/evolve/<loop>/bundle.json)")
    .action(async (loopId: string, opts: { out?: string }) => { try { await exportAction(loopId, opts); } catch (error) { failed("export", error); } });
  const trust = evolve.command("trust").description("In a deployment workspace: the evaluator keys and safety suites an owner accepts evolve receipts from");
  for (const change of ["add", "remove"] as const) {
    trust.command(change).description(change === "add" ? "Pin an evaluator public key or approve a safety suite (owner)" : "Remove a pinned key or approved safety suite by its id (owner)")
      .option(change === "add" ? "--evaluator-key <file>" : "--evaluator-key <id>", change === "add" ? "evaluator public key PEM file (from amc evolve export)" : "fingerprint shown by amc evolve trust list")
      .option(change === "add" ? "--safety-suite <file>" : "--safety-suite <id>", change === "add" ? "safety suite file; its pin is recorded" : "pin shown by amc evolve trust list")
      .requiredOption("--session-token-file <file>", "owner session token from amc approvals login")
      .option("--accept-unanchored-trust", ACCEPT_HELP)
      .action(async (opts: TrustOptions) => { try { await trustAction(change, opts); } catch (error) { failed(`trust ${change}`, error); } });
  }
  trust.command("list").description("List the pinned evaluator keys and approved safety suites").option("--json", "print JSON")
    .action(async (opts: { json?: boolean }) => { try { await listAction(opts); } catch (error) { failed("trust list", error); } });
  evolve.command("propose").description("In a deployment workspace: land an IMPROVED persona as a new preset that a block update policy runs only after version approval (owner)")
    .requiredOption("--receipt <file>", "evidence bundle from amc evolve export").requiredOption("--persona <file>", "the candidate persona the loop measured")
    .requiredOption("--agent <id>", "the agent whose version is approved").option("--preset <name>", "the production preset the loop measured as its baseline (default: the receipt's)")
    .requiredOption("--session-token-file <file>", "owner session token from amc approvals login")
    .option("--accept-unanchored-trust", ACCEPT_HELP)
    .option("--meta-receipt <file>", "the meta receipt (from amc evolve export <meta>) a held-out pack loop of amc evolve meta belongs to; experimental")
    .action(async (opts: ProposeOptions) => { try { await proposeAction(opts); } catch (error) { failed("propose", error); } });
}
