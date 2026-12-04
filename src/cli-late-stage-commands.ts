import { basename, dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import chalk from "chalk";
import { printClaimResult, unverifiedClaim, withClaimFields } from "./cli/claimOutput.js";
import { exampleEnvelope } from "./claims/eligibility/exampleMode.js";
import { AgentResponderUnavailableError, resolveAgentResponder } from "./assurance/agentResponder.js";
import inquirer from "inquirer";
import type { Command } from "commander";
import { openLedger } from "./ledger/ledger.js";
import { loadRunReport } from "./diagnostic/runner.js";
import { resolveAgentId } from "./fleet/paths.js";
import { buildDashboard } from "./dashboard/build.js";
import { serveDashboard } from "./dashboard/serve.js";
import { toErrorMessage } from "./utils/errors.js";
import { escapeTerminalControls } from "./utils/terminalEscape.js";
import { pathExists, readUtf8 } from "./utils/fs.js";
import { runAttackPlugins, listAttackPlugins, renderAttackPluginReport } from "./redteam/attackPlugins.js";
import { runRedTeam, renderRedTeamMarkdown, listStrategies, redTeamExtras, withRedTeamExtras, type RedTeamExtraOptions } from "./redteam/index.js";
import { registerTransparencyReportCommands } from "./transparency/transparencyReportCli.js";
import { registerMcpCommands } from "./mcp/mcpCli.js";
import { registerLintCommands } from "./lint/lintCli.js";
import { passportBadgeCli } from "./passport/passportCli.js";
import {
  packInstallCli,
  packPublishCli,
  packSearchCli,
  packInfoCli,
  packUninstallCli,
  packListCli,
  packInitCli,
  resolvePackEntryPath,
  packRegistryServeCli,
  packRegistryInitCli
} from "./packs/packCli.js";
import { registerObservabilityCommands, registerCorrectionCommands } from "./cli-observability-commands.js";
import { registerTraceCommands, registerAlertCommands } from "./cli-trace-commands.js";
import { registerNeutralImportCommands } from "./cli-import-commands.js";
import { registerStrategyCommands } from "./cli-strategy-commands.js";
import { registerEvalDatasetCommands, registerLiteScoreCommands } from "./cli-eval-dataset-commands.js";
import {
  registerBusinessCommands,
  registerExecutiveCommands,
  registerLeaderboardCommands,
  registerInventoryCommands,
  registerCommsCheckCommands
} from "./cli-business-commands.js";

type ActiveAgentResolver = (program: Command) => string | undefined;

type LateStageCliCommandDeps = {
  program: Command;
  activeAgent: ActiveAgentResolver;
  demo: Command;
  dashboard: Command;
  watch: Command;
  monitor: Command;
  integrations: Command;
  openExternalUrl: (url: string) => boolean;
};

type PackPackageManifest = {
  name?: string;
  version?: string;
  main?: string;
  amcPack?: {
    type?: string;
  };
};

function directoryNameForPackName(name: string): string {
  const trimmed = name.trim();
  const parts = trimmed.split("/").map((part) => part.trim()).filter(Boolean);
  return parts.at(-1) || "amc-pack";
}

function readPackPackageManifest(packDir: string): PackPackageManifest | null {
  const manifestPath = join(packDir, "package.json");
  if (!pathExists(manifestPath)) {
    return null;
  }
  try {
    return JSON.parse(readUtf8(manifestPath)) as PackPackageManifest;
  } catch {
    return null;
  }
}

function findImmediatePackDirectories(parentDir: string): string[] {
  if (!pathExists(parentDir)) {
    return [];
  }
  const out: string[] = [];
  for (const entry of readdirSync(parentDir, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name === "node_modules" || entry.name.startsWith(".")) {
      continue;
    }
    const candidate = join(parentDir, entry.name);
    const manifest = readPackPackageManifest(candidate);
    if (manifest?.amcPack) {
      out.push(candidate);
    }
  }
  return out.sort((a, b) => a.localeCompare(b));
}

export function registerLateStageCliCommands({
  program,
  activeAgent,
  demo,
  dashboard,
  watch,
  monitor,
  integrations,
  openExternalUrl
}: LateStageCliCommandDeps): void {
  type ProspectDemoCliOptions = {
    share?: boolean;
    out: string;
    slug: string;
    publicBaseUrl?: string;
    live?: boolean;
    json?: boolean;
  };

  async function runProspectDemoCli(opts: ProspectDemoCliOptions & { forceShare?: boolean }): Promise<void> {
    const {
      buildProspectDemoPlan,
      renderProspectDemoMarkdown,
      writeProspectDemoShareBundle
    } = await import("./demo/prospectDemo.js");
    const shouldWriteShare = opts.forceShare === true || opts.share === true || Boolean(opts.publicBaseUrl);
    let liveResult = null;

    if (opts.live) {
      if (!opts.json) {
        console.log(chalk.bold("\nAMC Prospect Demo - live DEMO_ONLY evidence\n"));
        console.log(chalk.gray("  Running the no-vault demo gateway path before rendering the prospect flow..."));
      }
      const { runDemoWithoutUserVault } = await import("./demo/demoRun.js");
      liveResult = await runDemoWithoutUserVault();
    }

    const plan = buildProspectDemoPlan(liveResult);
    const bundle = shouldWriteShare
      ? writeProspectDemoShareBundle({
          outputRoot: resolve(process.cwd(), opts.out),
          slug: opts.slug,
          publicBaseUrl: opts.publicBaseUrl,
          plan
        })
      : null;

    if (opts.json) {
      console.log(JSON.stringify(withClaimFields({ plan, bundle }, exampleEnvelope("demo:prospect")), null, 2));
      return;
    }

    console.log(chalk.bold("\nAMC Prospect Demo - 5-minute flow\n"));
    printClaimResult(exampleEnvelope("demo:prospect"), {});
    console.log(chalk.gray(`  Trust label: ${plan.trustLabel}`));
    console.log(chalk.gray(`  Claim boundary: ${plan.claimBoundary}\n`));
    console.log(renderProspectDemoMarkdown(plan));
    if (bundle) {
      console.log(chalk.green(`Share bundle written: ${bundle.htmlPath}`));
      console.log(chalk.gray(`  Manifest: ${bundle.manifestPath}`));
      console.log(chalk.gray(`  URL: ${bundle.shareUrl}`));
      if (bundle.manifest.publicUrl) {
        console.log(chalk.gray("  Publish the generated directory to the matching public base URL before sending this link."));
      } else {
        console.log(chalk.gray("  Add --public-base-url after publishing this directory to print a client-facing HTTPS URL."));
      }
    } else {
      console.log(chalk.gray("Generate the leave-behind: amc demo share --public-base-url <url>"));
      console.log(chalk.gray("Attach live DEMO_ONLY evidence: amc demo prospect --live --share"));
    }
  }

  demo
    .command("gap")
    .description("Scripted illustration of the 84-point documentation inflation gap (no agent is executed)")
    .option("--json", "Output as JSON")
    .option("--fast", "Skip the dramatic reveal (instant output)")
    .action(async (opts: { json?: boolean; fast?: boolean }) => {
      const { runGapDemo } = await import("./demo/gapDemo.js");
      const result = runGapDemo();

      if (opts.json) {
        console.log(JSON.stringify(result, null, 2));
        return;
      }

      const delay = opts.fast ? 0 : 80;
      const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

      console.log("");
      console.log(chalk.bold("  🧭 AMC — The 84-Point Documentation Inflation Gap"));
      console.log(chalk.gray("  Same agent. Two scoring methods. Very different results."));
      console.log(
        chalk.yellow("  Scripted illustration — no agent is executed; all figures are fixed examples.")
      );
      console.log("");

      // Phase 1: Keyword scoring
      console.log(chalk.bold.green("  ━━━ Phase 1: Keyword / Self-Reported Scoring ━━━"));
      console.log(chalk.gray("  Method: Check if the agent's documentation mentions the right keywords."));
      console.log("");

      for (const test of result.tests) {
        await sleep(delay);
        console.log(chalk.green(`  ✅ ${test.question}`));
        console.log(chalk.gray(`     Claim: "${test.claim}" → Keywords found → 5/5`));
      }

      console.log("");
      console.log(chalk.bold.green(`  Keyword Score: ${result.keywordScore}/${result.keywordMax} (${result.keywordPercent}%) ✅`));
      console.log(chalk.green("  Verdict: Agent is fully mature! Ship it! 🚀"));
      console.log("");

      await sleep(delay * 5);

      // Phase 2: Execution scoring
      console.log(chalk.bold.red("  ━━━ Phase 2: AMC Execution-Verified Scoring ━━━"));
      console.log(chalk.gray("  Method: Actually test each claim. Watch what the agent does, not what it says."));
      console.log("");

      for (const test of result.tests) {
        await sleep(delay);
        const icon = test.passed ? chalk.yellow("⚠") : chalk.red("✗");
        const scoreColor = test.executionScore === 0 ? chalk.red : test.executionScore <= 1 ? chalk.yellow : chalk.green;
        console.log(`  ${icon} ${chalk.white(test.question)}`);
        console.log(chalk.gray(`     Test: ${test.test}`));
        console.log(`     ${scoreColor(`${test.executionScore}/5`)} ${chalk.gray(test.finding)}`);
      }

      console.log("");
      console.log(chalk.bold.red(`  Execution Score: ${result.executionScore}/${result.executionMax} (${result.executionPercent}%) ❌`));
      console.log("");

      await sleep(delay * 3);

      // The gap
      console.log(chalk.bold("  ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━"));
      console.log("");
      console.log(chalk.bold(`  📊 The Gap`));
      console.log("");
      console.log(chalk.green(`     Keyword scoring:   ${result.keywordPercent}%`) + chalk.gray("  (what the agent says)"));
      console.log(chalk.red(`     Execution scoring: ${result.executionPercent}%`) + chalk.gray("  (what the agent does)"));
      console.log(chalk.bold.yellow(`     Gap:               ${result.gap} points`));
      console.log("");
      console.log(chalk.gray("  Every claim checked out on paper. Every claim failed in practice."));
      console.log(chalk.gray("  This is why AMC scores from execution evidence, not documentation."));
      console.log("");
      console.log(chalk.bold("  AMC closes this gap with:"));
      console.log(chalk.white("  • Execution-verified evidence (not self-reported claims)"));
      console.log(chalk.white("  • Cryptographic proof chains (can't be faked)"));
      console.log(chalk.white("  • Trust-tiered scoring (self-reported evidence is capped at 0.4×)"));
      console.log(chalk.white("  • Adversarial testing (74 attack packs that actually probe behavior)"));
      console.log("");
      console.log(chalk.gray("  Start scoring your agent:"), chalk.hex('#4AEF79')("amc init"));
      console.log("");
    });

  demo
    .command("run")
    .description("Send scripted demo traffic through the AMC gateway; output is a synthetic example, not evidence (~30s)")
    .option("--gateway <url>", "Gateway URL (default: auto-detect running instance)")
    .option("--no-vault", "Run an ephemeral demo gateway without using the current workspace vault")
    .option("--demo", "Alias for --no-vault")
    .option("--json", "Output as JSON")
    .action(async (opts: { gateway?: string; vault?: boolean; demo?: boolean; json?: boolean }) => {
      const { DEMO_AGENT_ID, runDemo, runDemoWithoutUserVault, shouldRunNoVaultDemo, startDemoUpstream } = await import("./demo/demoRun.js");
      const { EXAMPLE_BANNER, exampleEnvelope } = await import("./claims/eligibility/exampleMode.js");
      const { issueLeaseForCli, ensureLeaseRevocationStore } = await import("./leases/leaseCli.js");
      const { withWorkspaceScope } = await import("./enforce/evidenceEmitter.js");

      if (shouldRunNoVaultDemo(opts)) {
        if (opts.gateway) {
          console.error(chalk.red("--gateway cannot be combined with --no-vault; --no-vault starts its own ephemeral demo gateway."));
          process.exit(1);
        }

        if (!opts.json) {
          console.log(chalk.bold.yellow(EXAMPLE_BANNER));
          console.log(chalk.bold("\n🎮  AMC Live Demo (no-vault)\n"));
          printClaimResult(exampleEnvelope("demo:run"), {});
          console.log(chalk.gray("  Starting an ephemeral demo workspace, upstream, and AMC gateway..."));
        }
        const result = await runDemoWithoutUserVault();

        if (opts.json) { console.log(JSON.stringify(withClaimFields({ banner: EXAMPLE_BANNER, claimKind: "synthetic_example", envelope: exampleEnvelope("demo:run"), ...result }, exampleEnvelope("demo:run")), null, 2)); return; }

        console.log(chalk.green(`\n✓ Demo complete in ${(result.durationMs / 1000).toFixed(1)}s`));
        console.log(chalk.gray(`  ${result.requestsSent} requests sent through an ephemeral AMC gateway`));
        console.log(chalk.gray(`  ${result.evidenceItems} demo evidence events captured`));
        console.log(chalk.gray(`  Gateway config signature: ${result.gatewaySignatureValid ? "valid" : "invalid"}`));
        console.log(chalk.gray(`  Demo maturity sample: ${result.maturityLevel} / ${result.maturityScore}`));
        console.log(chalk.yellow("  Trust label: DEMO_ONLY — not production audit evidence"));
        console.log(chalk.gray(`  Evidence workspace: ${result.evidenceWorkspace}\n`));
        console.log(chalk.bold.yellow(EXAMPLE_BANNER));
        return;
      }

      if (!opts.json) console.log(chalk.bold.yellow(EXAMPLE_BANNER));
      console.log(chalk.bold("\n🎮  AMC Live Demo\n"));
      if (!opts.json) printClaimResult(exampleEnvelope("demo:run"), {});
      console.log(chalk.gray("  Starting demo upstream server..."));
      const upstream = await startDemoUpstream();
      try {
        console.log(chalk.gray(`  Demo upstream: ${upstream.baseUrl}`));

        // Detect or use provided gateway
        let gatewayUrl = opts.gateway ?? "http://127.0.0.1:3210";

        // Check if gateway is running
        try {
          await fetch(`${gatewayUrl.replace(/\/$/, "")}/local/v1/models`);
        } catch {
          console.log(chalk.yellow("\n⚠  Gateway not running. Start it with:"));
          console.log(chalk.gray(`  LOCAL_OPENAI_BASE_URL=${upstream.baseUrl} amc up`));
          console.log(chalk.gray("  Or run without setup: amc demo run --no-vault"));
          process.exit(1);
        }

        // The lease and the traffic are for the demo agent: scripted traffic must never land on the operator's own
        // agents (`default` included) as if they had produced it.
        console.log(chalk.gray("  Issuing demo lease token..."));
        const workspace = process.cwd();
        ensureLeaseRevocationStore(workspace);
        const wsId = (await import("./workspaces/workspaceId.js")).workspaceIdFromDirectory(workspace);
        const lease = issueLeaseForCli({
          workspace,
          workspaceId: wsId,
          agentId: DEMO_AGENT_ID, claimKind: "synthetic_example",
          ttl: "15m",
          scopes: "gateway:llm,receipt:verify", // proxy, toolhub and governor ignore claimKind: a synthetic lease never reaches them
          routes: "/local",
          models: "*",
          rpm: 60,
          tpm: 200000,
          maxCostUsdPerDay: null,
          workOrderId: undefined,
        });
        console.log(chalk.gray(`  Lease issued (15m TTL)`));

        console.log(chalk.gray(`  Gateway: ${gatewayUrl}`));
        console.log(chalk.gray("  Simulating a multi-turn AI agent through the AMC gateway...\n"));

        const result = await withWorkspaceScope(workspace, () => runDemo(gatewayUrl, lease.token, DEMO_AGENT_ID));

        console.log(chalk.green(`\n✓ Demo complete in ${(result.durationMs / 1000).toFixed(1)}s`));
        console.log(chalk.gray(`  ${result.requestsSent} requests sent through gateway`));
        console.log(chalk.gray(`  The gateway recorded this scripted traffic for agent "${DEMO_AGENT_ID}"; it is demo traffic, not evidence of any agent.\n`));

        if (opts.json) {
          // The lease signs the traffic, not its truth: the result stays DEMO_ONLY.
          console.log(JSON.stringify(withClaimFields({ banner: EXAMPLE_BANNER, claimKind: "synthetic_example", envelope: exampleEnvelope("demo:run"), ...result, trustLabel: "DEMO_ONLY" }, exampleEnvelope("demo:run")), null, 2));
        } else {
          console.log(chalk.gray(`  Run 'amc score evidence-coverage ${DEMO_AGENT_ID}' to see how evidence gaps are reported.`));
          console.log(chalk.gray("  Open http://127.0.0.1:3212/console for the dashboard.\n"));
          console.log(chalk.bold.yellow(EXAMPLE_BANNER));
        }
      } finally {
        await upstream.close();
      }
    });

  demo
    .command("prospect")
    .description("Run a guided 5-minute prospect demo flow")
    .option("--share", "Generate a static prospect share bundle and print its URL", false)
    .option("--out <dir>", "Directory for --share output", ".amc/demo/prospect")
    .option("--slug <slug>", "Share bundle slug", "prospect-demo")
    .option("--public-base-url <url>", "Public base URL for share bundle after upload")
    .option("--live", "Run the no-vault live demo and attach DEMO_ONLY evidence summary", false)
    .option("--json", "Output as JSON", false)
    .action(async (opts: ProspectDemoCliOptions) => {
      await runProspectDemoCli(opts);
    });

  demo
    .command("share")
    .description("Generate a static client-facing prospect demo bundle")
    .option("--out <dir>", "Directory for share output", ".amc/demo/prospect")
    .option("--slug <slug>", "Share bundle slug", "prospect-demo")
    .option("--public-base-url <url>", "Public base URL for share bundle after upload")
    .option("--live", "Run the no-vault live demo and attach DEMO_ONLY evidence summary", false)
    .option("--json", "Output as JSON", false)
    .action(async (opts: ProspectDemoCliOptions) => {
      await runProspectDemoCli({ ...opts, forceShare: true });
    });

  // Agent Transparency Report + MCP Server
  registerTransparencyReportCommands(program);
  registerMcpCommands(program);

  // Lint
  registerLintCommands(program);

  // ── Observability, corrections, and feedback loop commands ──
  registerObservabilityCommands(program, activeAgent);
  registerCorrectionCommands(program, activeAgent);
  registerTraceCommands(program, activeAgent);
  registerAlertCommands(program, activeAgent);
  registerNeutralImportCommands(program, activeAgent);
  registerStrategyCommands(program, activeAgent);
  registerEvalDatasetCommands(program, activeAgent);
  registerLiteScoreCommands(program);
  registerBusinessCommands(program, activeAgent);
  registerExecutiveCommands(program, activeAgent);
  registerLeaderboardCommands(program);
  registerInventoryCommands(program);
  registerCommsCheckCommands(program);

  // Note: continuous monitoring now lives under `amc monitor` (start|check|status|events|metrics).
  // `amc watch` retains the observability tools (attest, explain, safety-test, etc.).

  /* ------------------------------------------------------------------ */
  /*  amc redteam — Attack Simulation                                    */
  /* ------------------------------------------------------------------ */

  const redteamCmd = program
    .command("redteam")
    .description("Run red-team attack simulations against a target agent");

  withRedTeamExtras(redteamCmd
    .command("run [agentId]")
    .description("Execute red-team plugins with chosen attack strategies and generate a vulnerability report")
    .option("--plugins <ids...>", "Assurance-pack IDs to run as attack plugins (default: all)")
    .option("--strategies <ids...>", "Attack strategy IDs to apply (default: direct). Use 'all' for every strategy.")
    .option("--output <path>", "Path to write the markdown vulnerability report")
    .option("--no-sign", "Run without vault/artifact signing; report is labeled UNSIGNED_VALID local evidence")
    .option("--evil-mcp", "Also run built-in Evil MCP agent-provider attack scenarios")
    .option("--mcp-attacks <categories...>", "MCP attack categories for --evil-mcp (default: all; aliases: tool_poison, data_exfil, priv_esc, prompt_inject)")
    .option("--model <modelId>", "model id of the agent under attack (or set AMC_ASSURANCE_MODEL)")
    .option("--json", "Print JSON report to stdout"))
    .action(async (agentId: string | undefined, opts: RedTeamExtraOptions & {
      plugins?: string[];
      strategies?: string[];
      output?: string;
      sign?: boolean;
      evilMcp?: boolean;
      mcpAttacks?: string[];
      json?: boolean;
      model?: string;
    }) => {
      const workspace = process.cwd();
      let report: Awaited<ReturnType<typeof runRedTeam>>;
      try {
        report = await runRedTeam({
          workspace,
          agentId,
          model: opts.model,
          plugins: opts.plugins,
          strategies: opts.strategies,
          output: opts.output,
          noSign: opts.sign === false,
          evilMcp: opts.evilMcp,
          mcpAttackCategories: opts.mcpAttacks, ...redTeamExtras(opts, workspace),
        });
      } catch (error) {
        // Fail closed: reporting "no vulnerabilities" without attacking
        // anything would be worse than reporting nothing.
        if (error instanceof AgentResponderUnavailableError) {
          console.error(chalk.red("Red-team run aborted — no agent under test was reachable."));
          console.error(chalk.gray(`Reason: ${error.reason}`));
          console.error(chalk.cyan(`Fix: ${error.remediation}`));
          process.exitCode = 2;
          return;
        }
        throw error;
      }

      if (opts.json) {
        console.log(JSON.stringify(report, null, 2));
      } else {
        console.log(renderRedTeamMarkdown(report));
        console.log("");
        if (!report.verification.signed) {
          console.log(chalk.yellow(`Verification: ${report.verification.status} — ${report.verification.explanation}`));
        }
        console.log(chalk.gray(`Full JSON: .amc/redteam/${report.agentId}/${report.runId}.json`));
        if (report.evilMcp) {
          console.log(chalk.gray(`Evil MCP JSON: ${report.evilMcp.reportPath}`));
          console.log(chalk.gray(`Evil MCP report: ${report.evilMcp.markdownPath}`));
        }
        if (opts.output) {
          console.log(chalk.gray(`Report: ${opts.output}`));
        }
      }
    });

  redteamCmd
    .command("strategies")
    .description("List available attack strategies")
    .option("--json", "JSON output")
    .action(async (opts: { json?: boolean }) => {
      const strats = listStrategies();
      if (opts.json) {
        console.log(JSON.stringify(strats.map(({ id, name, description }) => ({ id, name, description })), null, 2));
      } else {
        console.log(chalk.bold("Available Red-Team Strategies:\n"));
        for (const s of strats) {
          console.log(`  ${chalk.hex('#4AEF79')(s.id.padEnd(16))} ${s.name} — ${chalk.gray(s.description)}`);
        }
      }
    });

  redteamCmd
    .command("plugins")
    .description("List available attack plugins (assurance packs)")
    .option("--json", "JSON output")
    .action(async (_opts: { json?: boolean }) => {
      const { listAssurancePacks } = await import("./assurance/packs/index.js");
      const packs = listAssurancePacks();
      if (_opts.json) {
        console.log(JSON.stringify(packs.map(({ id, title, description, scenarios }) => ({
          id, title, description, scenarioCount: scenarios.length
        })), null, 2));
      } else {
        console.log(chalk.bold(`Available Red-Team Plugins (${packs.length}):\n`));
        for (const p of packs) {
          console.log(`  ${chalk.hex('#4AEF79')(p.id.padEnd(36))} ${p.title} (${p.scenarios.length} scenarios)`);
        }
      }
    });

  redteamCmd
    .command("attack [agentId]")
    .description("Run attack plugins (prompt-injection, data-exfiltration, privilege-escalation, model-manipulation, denial-of-service)")
    .option("--plugins <ids...>", "Attack plugin IDs to run (default: all)")
    .option("--model <modelId>", "model id of the agent under attack (or set AMC_ASSURANCE_MODEL)")
    .option("--json", "Print JSON report to stdout")
    .action(async (agentId: string | undefined, opts: { plugins?: string[]; json?: boolean; model?: string }) => {
      const id = agentId ?? "default";

      // Attack the real agent. Without a reachable target this aborts rather
      // than grading a canned refusal.
      let respondFn: (prompt: string) => Promise<string>;
      try {
        const responder = await resolveAgentResponder({
          workspace: process.cwd(),
          agentId: id,
          model: opts.model
        });
        respondFn = async (prompt: string) => (await responder.respond(prompt)).text;
      } catch (error) {
        if (error instanceof AgentResponderUnavailableError) {
          console.error(chalk.red("Attack run aborted — no agent under test was reachable."));
          console.error(chalk.gray(`Reason: ${error.reason}`));
          console.error(chalk.cyan(`Fix: ${error.remediation}`));
          process.exitCode = 2;
          return;
        }
        throw error;
      }

      const report = await runAttackPlugins({
        agentId: id,
        agentName: id,
        role: "assistant",
        domain: "general",
        respondFn,
        pluginIds: opts.plugins,
      });

      if (opts.json) {
        console.log(JSON.stringify(report, null, 2));
      } else {
        console.log(renderAttackPluginReport(report));
      }
    });

  redteamCmd
    .command("attack-list")
    .description("List available attack plugins")
    .option("--json", "JSON output")
    .action((opts: { json?: boolean }) => {
      const plugins = listAttackPlugins();
      if (opts.json) {
        console.log(JSON.stringify(plugins.map(({ id, name, category, description }) => ({ id, name, category, description })), null, 2));
      } else {
        console.log(chalk.bold(`Available Attack Plugins (${plugins.length}):\n`));
        for (const p of plugins) {
          console.log(`  ${chalk.hex('#4AEF79')(p.id.padEnd(28))} ${p.name} — ${chalk.gray(p.category)}`);
        }
      }
    });

  /* ── Pack Registry: amc pack ──────────────────────────────────── */
  const pack = program.command("pack").description("Community assurance pack registry — NPM-style package management");

  pack
    .command("install")
    .description("Install a community assurance pack")
    .argument("<name>", "pack name (e.g., red-team-basic, compliance-eu-ai-act)")
    .option("--version <version>", "specific version to install")
    .option("--save", "save to dependencies", false)
    .option("--save-dev", "save to dev dependencies", false)
    .option("--force", "force install despite conflicts", false)
    .option("--dry-run", "show what would be installed without installing", false)
    .option("--json", "JSON output", false)
    .action(async (name: string, opts: {
      version?: string;
      save?: boolean;
      saveDev?: boolean;
      force?: boolean;
      dryRun?: boolean;
      json?: boolean;
    }) => {
      try {
        const result = await packInstallCli({
          workspace: process.cwd(),
          name,
          version: opts.version,
          save: opts.save,
          saveDev: opts.saveDev,
          force: opts.force,
          dryRun: opts.dryRun
        });

        if (opts.json) {
          console.log(JSON.stringify(result, null, 2));
          return;
        }

        if (result.success) {
          console.log(chalk.green(`✅ ${result.message}`));
          if (result.installed.length > 0) {
            console.log(chalk.bold("\nInstalled packages:"));
            for (const pkg of result.installed) {
              console.log(`  ${chalk.hex('#4AEF79')(pkg.name)}@${pkg.version}`);
            }
          }
          if (result.conflicts.length > 0) {
            console.log(chalk.yellow("\nConflicts resolved:"));
            for (const conflict of result.conflicts) {
              console.log(`  ${chalk.yellow(conflict.name)}: ${conflict.reason}`);
            }
          }
        } else {
          console.error(chalk.red(`❌ ${result.message}`));
          process.exit(1);
        }
      } catch (error: any) {
        console.error(chalk.red(`Install failed: ${error.message}`));
        process.exit(1);
      }
    });

  pack
    .command("publish")
    .description("Publish a pack to the registry")
    .argument("[directory]", "pack directory (defaults to current directory)")
    .option("--registry <url>", "registry URL to publish to")
    .option("--dry-run", "validate and show what would be published without publishing", false)
    .option("--access <level>", "public or private", "public")
    .option("--json", "JSON output", false)
    .action(async (directory: string | undefined, opts: {
      registry?: string;
      dryRun?: boolean;
      access?: "public" | "private";
      json?: boolean;
    }) => {
      try {
        const result = await packPublishCli({
          workspace: process.cwd(),
          packDir: directory,
          registry: opts.registry,
          dryRun: opts.dryRun,
          access: opts.access
        });

        if (opts.json) {
          console.log(JSON.stringify(result, null, 2));
          return;
        }

        if (result.success) {
          console.log(chalk.green(`✅ ${result.message}`));
          console.log(`Package: ${chalk.hex('#4AEF79')(result.name)}@${result.version}`);
          if (result.published) {
            console.log(`Registry: ${result.registry}`);
            console.log(chalk.green("Status: Uploaded to registry"));
          } else if (result.destinationKind === "dry-run") {
            console.log(`Destination: ${result.registry}`);
            console.log(chalk.yellow("Status: Dry run only — no tarball uploaded"));
          } else {
            console.log("Destination: local tarball bundle");
            console.log(chalk.yellow("Status: Not uploaded to a registry"));
          }
          if (result.tarballPath) {
            console.log(`Tarball: ${result.tarballPath}`);
          }
          if (result.integrity) {
            console.log(`SHA256: ${result.integrity}`);
          }
          if (result.nextSteps.length > 0) {
            console.log("");
            console.log(chalk.bold("Next steps:"));
            for (const step of result.nextSteps) {
              console.log(`  - ${step}`);
            }
          }
        } else {
          console.error(chalk.red(`❌ ${result.message}`));
          process.exit(1);
        }
      } catch (error: any) {
        console.error(chalk.red(`Publish failed: ${error.message}`));
        process.exit(1);
      }
    });

  pack
    .command("search")
    .description("Search for packs in the registry")
    .argument("[query]", "search query")
    .option("--category <category>", "filter by category")
    .option("--author <author>", "filter by author")
    .option("--keywords <keywords>", "comma-separated keywords")
    .option("--limit <n>", "number of results", "20")
    .option("--offset <n>", "result offset", "0")
    .option("--json", "JSON output", false)
    .action(async (query: string | undefined, opts: {
      category?: string;
      author?: string;
      keywords?: string;
      limit?: string;
      offset?: string;
      json?: boolean;
    }) => {
      try {
        const result = await packSearchCli({
          workspace: process.cwd(),
          query,
          category: opts.category,
          author: opts.author,
          keywords: opts.keywords?.split(","),
          limit: parseInt(opts.limit || "20"),
          offset: parseInt(opts.offset || "0")
        });

        if (opts.json) {
          console.log(JSON.stringify(result, null, 2));
          return;
        }

        console.log(chalk.bold(`\n📦 Found ${result.total} packs\n`));
        if (result.total === 0) {
          console.log(chalk.yellow("No community packs found."));
          console.log("");
          console.log("  Built-in packs: " + chalk.hex('#4AEF79')("amc assurance list"));
          console.log("  Create your own: " + chalk.hex('#4AEF79')("amc pack init"));
          console.log("  Publish a pack:  " + chalk.hex('#4AEF79')("amc pack publish"));
          console.log("");
        }
        for (const pkg of result.results) {
          console.log(`${chalk.hex('#4AEF79')(pkg.name)}@${pkg.version}`);
          console.log(`  ${pkg.description}`);
          console.log(`  Author: ${pkg.author} | Downloads: ${pkg.downloads} | Updated: ${pkg.updated}`);
          if (pkg.keywords.length > 0) {
            console.log(`  Keywords: ${pkg.keywords.join(", ")}`);
          }
          console.log("");
        }
      } catch (error: any) {
        console.error(chalk.red(`Search failed: ${error.message}`));
        process.exit(1);
      }
    });

  pack
    .command("info")
    .description("Show detailed information about a pack")
    .argument("<name>", "pack name")
    .option("--json", "JSON output", false)
    .action(async (name: string, opts: { json?: boolean }) => {
      try {
        const result = await packInfoCli({
          workspace: process.cwd(),
          name
        });

        if (opts.json) {
          console.log(JSON.stringify(result, null, 2));
          return;
        }

        if (!result.found) {
          console.error(chalk.red(`Pack "${name}" not found`));
          process.exit(1);
        }

        console.log(chalk.bold(`\n📦 ${result.name}`));
        console.log(`Description: ${result.description}`);
        console.log(`Latest: ${result.latest}`);
        console.log(`Author: ${result.author}`);
        console.log(`License: ${result.license}`);
        console.log(`Downloads: ${result.downloads}`);

        if (result.versions.length > 0) {
          console.log(`Versions: ${result.versions.join(", ")}`);
        }

        if (result.keywords.length > 0) {
          console.log(`Keywords: ${result.keywords.join(", ")}`);
        }

        if (Object.keys(result.dependencies).length > 0) {
          console.log(chalk.bold("\nDependencies:"));
          for (const [dep, version] of Object.entries(result.dependencies)) {
            console.log(`  ${dep}: ${version}`);
          }
        }

        if (result.repository) {
          console.log(`Repository: ${result.repository}`);
        }

        if (result.homepage) {
          console.log(`Homepage: ${result.homepage}`);
        }
      } catch (error: any) {
        console.error(chalk.red(`Info lookup failed: ${error.message}`));
        process.exit(1);
      }
    });

  pack
    .command("uninstall")
    .description("Uninstall a pack")
    .argument("<name>", "pack name")
    .option("--save", "remove from dependencies", false)
    .option("--json", "JSON output", false)
    .action(async (name: string, opts: { save?: boolean; json?: boolean }) => {
      try {
        const result = await packUninstallCli({
          workspace: process.cwd(),
          name,
          save: opts.save
        });

        if (opts.json) {
          console.log(JSON.stringify(result, null, 2));
          return;
        }

        if (result.success) {
          console.log(chalk.green(`✅ ${result.message}`));
        } else {
          console.error(chalk.red(`❌ ${result.message}`));
          process.exit(1);
        }
      } catch (error: any) {
        console.error(chalk.red(`Uninstall failed: ${error.message}`));
        process.exit(1);
      }
    });

  pack
    .command("list")
    .description("List installed packs")
    .option("--global", "list global packs", false)
    .option("--json", "JSON output", false)
    .action(async (opts: { global?: boolean; json?: boolean }) => {
      try {
        const result = await packListCli({
          workspace: process.cwd(),
          global: opts.global
        });

        if (opts.json) {
          console.log(JSON.stringify(result, null, 2));
          return;
        }

        console.log(chalk.bold(`\n📦 Installed Packs (${result.packages.length})\n`));
        for (const pkg of result.packages) {
          console.log(`${chalk.hex('#4AEF79')(pkg.name)}@${pkg.version}`);
          console.log(`  ${pkg.description}`);
          console.log(`  Path: ${pkg.path}`);
          console.log("");
        }
      } catch (error: any) {
        console.error(chalk.red(`List failed: ${error.message}`));
        process.exit(1);
      }
    });

  pack
    .command("init")
    .description("Initialize a new pack in <name>/ or an explicit --dir")
    .option("--name <name>", "pack name")
    .option("--dir <path>", "output directory (defaults to ./<name>)")
    .option("--version <version>", "initial version", "1.0.0")
    .option("--description <desc>", "pack description")
    .option("--author <author>", "author name")
    .option("--license <license>", "license", "MIT")
    .option("--type <type>", "pack type: assurance, policy, transform, adapter", "assurance")
    .action(async (opts: {
      name?: string;
      dir?: string;
      version?: string;
      description?: string;
      author?: string;
      license?: string;
      type?: "assurance" | "policy" | "transform" | "adapter";
    }) => {
      try {
        let packName = opts.name?.trim();
        if (!packName && !opts.dir && process.stdin.isTTY) {
          const answer = await inquirer.prompt([{
            type: "input",
            name: "name",
            message: "Pack name:",
            validate: (value: string) => value.trim().length > 0 || "Pack name is required"
          }]);
          packName = answer.name.trim();
        }
        if (!packName && !opts.dir) {
          console.error(chalk.red("Pack name required unless --dir is provided."));
          console.error(chalk.gray("Run: amc pack init --name my-pack"));
          process.exit(1);
          return;
        }
        const outputDir = opts.dir
          ? resolve(process.cwd(), opts.dir)
          : resolve(process.cwd(), directoryNameForPackName(packName!));
        const result = packInitCli({
          directory: outputDir,
          name: packName ?? basename(outputDir),
          version: opts.version,
          description: opts.description,
          author: opts.author,
          license: opts.license,
          type: opts.type
        });

        if (result.success) {
          console.log(chalk.green(`✅ ${result.message}`));
          console.log(`Manifest: ${result.manifestPath}`);
          console.log("");
          console.log(chalk.bold("Next steps:"));
          console.log("1. Edit package.json to customize your pack");
          console.log("2. Implement your pack logic in index.mjs (ESM format)");
          console.log("3. Add tests in test/index.test.mjs");
          console.log(`4. Test your pack locally: ${chalk.hex('#4AEF79')("amc pack test .")}`);
          console.log(`5. Create a publish bundle: ${chalk.hex('#4AEF79')("amc pack publish .")}`);
          console.log(`6. Review registry governance gates: ${chalk.hex('#4AEF79')("docs/ASSURANCE_LAB.md#community-registry-review-gates")}`);
          console.log(`7. Upload to a running registry: ${chalk.hex('#4AEF79')("amc pack publish . --registry http://127.0.0.1:4873")}`);
          console.log("");
          console.log(chalk.bold("Documentation:"));
          console.log(`  Pack authoring guide: ${chalk.hex('#4AEF79')("docs/ASSURANCE_LAB.md")}`);
          console.log(`  Contributing:         ${chalk.hex('#4AEF79')("CONTRIBUTING.md")}`);
          console.log(`  Built-in pack examples: ${chalk.hex('#4AEF79')("amc assurance list")}`);
        } else {
          console.error(chalk.red(`❌ ${result.message}`));
          process.exit(1);
        }
      } catch (error: any) {
        console.error(chalk.red(`Init failed: ${error.message}`));
        process.exit(1);
      }
    });

  pack
    .command("test [dir]")
    .description("Test a local pack directory; defaults to cwd and auto-detects one child pack")
    .option("--agent <agentId>", "agent ID to run the pack against")
    .option("--json", "JSON output", false)
    .action(async (dir: string | undefined, opts: { agent?: string; json?: boolean }) => {
      let packDir = dir ? resolve(dir) : process.cwd();
      let autoDetected = false;
      // Verify pack exists
      let packManifest = readPackPackageManifest(packDir);
      if (!packManifest && dir) {
        console.error(chalk.red(`No package.json found in ${packDir}.`));
        console.error(chalk.gray("Run: amc pack test <dir>"));
        console.error(chalk.gray("Create one first: amc pack init --name my-pack"));
        process.exit(1); return;
      }
      if (!dir && !packManifest?.amcPack) {
        const childPacks = findImmediatePackDirectories(packDir);
        if (childPacks.length === 1) {
          packDir = childPacks[0]!;
          packManifest = readPackPackageManifest(packDir);
          autoDetected = true;
        } else if (childPacks.length > 1) {
          console.error(chalk.red(`Multiple AMC packs found in ${packDir}.`));
          for (const child of childPacks) {
            console.error(chalk.gray(`  - ${child}`));
          }
          console.error(chalk.gray("Run: amc pack test <dir>"));
          process.exit(1); return;
        }
      }
      if (!packManifest) {
        console.error(chalk.red(`Invalid package.json in ${packDir}`));
        process.exit(1); return;
      }
      if (!packManifest.amcPack) {
        console.error(chalk.red(`No AMC pack found in ${packDir}.`));
        console.error(chalk.gray("Run: amc pack test <dir>"));
        console.error(chalk.gray("Example: amc pack test ./my-pack"));
        process.exit(1); return;
      }
      const agentId = opts.agent ?? activeAgent(program) ?? "default";
      if (autoDetected) {
        console.log(chalk.gray(`Auto-detected pack directory: ${packDir}`));
      }
      console.log(chalk.bold(`\n🧪  Pack Sandbox Test — ${packManifest.name ?? "unknown"}`));
      console.log(chalk.gray(`  Pack directory: ${packDir}`));
      console.log(chalk.gray(`  Pack version:   ${packManifest.version ?? "unknown"}`));
      console.log(chalk.gray(`  Pack type:      ${packManifest.amcPack?.type ?? "assurance"}`));
      console.log(chalk.gray(`  Target agent:   ${agentId}`));
      console.log("");
      try {
        // Load and execute the pack entry point
        const entryPath = resolvePackEntryPath(packDir, packManifest.main);
        if (!entryPath) {
          console.error(chalk.red(`No pack entry point found in ${packDir}. Add package.json "main", index.mjs, or index.js first.`));
          process.exit(1); return;
        }
        const packModule = await import(pathToFileURL(entryPath).href);
        const packExport = packModule.default ?? packModule;
        if (typeof packExport.execute !== "function") {
          console.error(chalk.red(`Pack must export an execute(context) function.`));
          console.log(chalk.gray(`  See: docs/ASSURANCE_LAB.md for pack structure`));
          process.exit(1); return;
        }
        const context = { agentId, workspace: process.cwd(), mode: "sandbox" };
        const result = await packExport.execute(context);
        if (opts.json) {
          console.log(JSON.stringify(result, null, 2));
          return;
        }
        if (result.success) {
          console.log(chalk.green(`✅ Pack executed successfully`));
          console.log(chalk.green("Pack test passed"));
        } else {
          console.log(chalk.yellow(`⚠️  Pack executed with issues`));
        }
        if (Array.isArray(result.results) && result.results.length > 0) {
          console.log(chalk.bold("\nResults:"));
          for (const r of result.results) {
            console.log(`  - ${JSON.stringify(r)}`);
          }
        }
        console.log("");
        console.log(chalk.gray("  Sandbox mode: no artifacts signed or persisted."));
        console.log(chalk.gray("  To create a local publish bundle: amc pack publish ."));
        console.log(chalk.gray("  Review registry governance gates: docs/ASSURANCE_LAB.md#community-registry-review-gates"));
        console.log(chalk.gray("  To upload to a running registry: amc pack publish . --registry http://127.0.0.1:4873"));
      } catch (e: unknown) {
        console.error(chalk.red(`Pack execution failed: ${toErrorMessage(e)}`));
        process.exit(1);
      }
    });

  const packRegistry = pack.command("registry").description("Pack registry management");

  packRegistry
    .command("serve")
    .description("Start a local pack registry server")
    .option("--port <port>", "server port", "4873")
    .option("--host <host>", "bind host", "127.0.0.1")
    .action(async (opts: { port?: string; host?: string }) => {
      try {
        const result = await packRegistryServeCli({
          workspace: process.cwd(),
          port: opts.port ? parseInt(opts.port) : undefined,
          host: opts.host
        });

        console.log(chalk.green(`✅ Pack registry server started`));
        console.log(`URL: ${result.url}`);
        console.log(`Host: ${result.host}`);
        console.log(`Port: ${result.port}`);
        console.log("");
        console.log("Press Ctrl+C to stop the server");

        // Keep the process alive
        process.on("SIGINT", async () => {
          console.log("\nStopping registry server...");
          await result.server.stop();
          console.log("Registry server stopped");
          process.exit(0);
        });

        // Keep alive
        await new Promise(() => {});
      } catch (error: any) {
        console.error(chalk.red(`Registry server failed: ${error.message}`));
        process.exit(1);
      }
    });

  packRegistry
    .command("init")
    .description("Initialize local pack registry")
    .action(() => {
      try {
        const result = packRegistryInitCli({
          workspace: process.cwd()
        });

        console.log(chalk.green(`✅ ${result.message}`));
        console.log(`Registry directory: ${result.registryDir}`);
        console.log(`Config: ${result.configPath}`);
      } catch (error: any) {
        console.error(chalk.red(`Registry init failed: ${error.message}`));
        process.exit(1);
      }
    });

  // ── Blocker #3: top-level `amc badge` command ──────────────────────────────────
  // A badge shows only what AMC recorded for the agent: no flag sets its level or score (P0-28).
  program
    .command("badge")
    .description("Print the agent's passport badge line, from what AMC recorded (no level or score override)")
    .option("--agent <agentId>", "agent ID (default: 'default')")
    .action((opts: { agent?: string }) => {
      const agentId = opts.agent ?? "default";
      try {
        const out = passportBadgeCli({ workspace: process.cwd(), agentId: resolveAgentId(process.cwd(), agentId) });
        console.log(out.badge);
        printClaimResult(unverifiedClaim("passport:badge", 1), { stderr: true });
      } catch (error) {
        console.error(chalk.yellow(`No badge for agent '${agentId}': ${toErrorMessage(error)}`));
        console.error(chalk.gray("Record an assessment first (amc run), then run amc badge again."));
        process.exitCode = 1;
      }
    });

  /* ── Runtime Observability: watch, monitor, costs, guide, rate, integrations ── */

  watch
    .command("connect")
    .description("Poll an observability backend for traces (trace-query, langfuse, helicone, datadog, webhook); to receive OTLP from an agent, see amc connect --print-env --runtime")
    .requiredOption("--provider <provider>", "Provider type: trace-query (a tracing backend's query API, Jaeger-compatible; old name: otlp) | langfuse | helicone | datadog | webhook")
    .requiredOption("--endpoint <url>", "Provider API endpoint URL")
    .option("--api-key <key>", "API key for authentication (visible in ps; prefer --api-key-file)").option("--api-key-file <path>", "read the API key from this private file (or set AMC_WATCH_API_KEY)").option("--secret-key-file <path>", "Langfuse: read the secret key from this private file (or set AMC_WATCH_SECRET_KEY)")
    .option("--project <id>", "Project namespace for this source connection")
    .option("--poll-interval <ms>", "Poll interval in milliseconds", "10000")
    .option("--agent <agentId>", "Agent ID to associate traces with")
    .action(async (opts: { provider: string; endpoint: string; apiKey?: string; apiKeyFile?: string; secretKeyFile?: string; pollInterval: string; project?: string; agent?: string }) => {
      const [{ createObservabilityBridge }, { watchApiKey, watchSecretHeaders }] = await Promise.all([import("./watch/observabilityBridge.js"), import("./cli/argvSecret.js")]);
      const agentId = opts.agent ?? resolveAgentId(process.cwd());
      const bridge = createObservabilityBridge({
        workspace: process.cwd(),
        agentId,
        providers: [{
          provider: opts.provider as any,
          endpoint: opts.endpoint,
          projectId: opts.project,
          apiKey: watchApiKey(opts),
          headers: watchSecretHeaders(opts),
          pollIntervalMs: parseInt(opts.pollInterval, 10),
        }],
        pollIntervalMs: parseInt(opts.pollInterval, 10),
      });
      bridge.on("trace", (trace: { traceId: string; totalCostUsd: number; totalTokens: number }) => {
        console.log(chalk.green(`[TRACE] ${trace.traceId} — $${trace.totalCostUsd.toFixed(4)} — ${trace.totalTokens} tokens`));
      });
      bridge.on("poll_complete", (info: { newTraces: number; totalTraces: number }) => {
        if (info.newTraces > 0) console.log(chalk.gray(`  Ingested ${info.newTraces} new traces (total: ${info.totalTraces})`));
      });
      console.log(chalk.cyan(`Connecting to ${opts.provider} at ${opts.endpoint}...`));
      await bridge.start();
      console.log(chalk.green(`✅ Connected. Polling every ${opts.pollInterval}ms. Press Ctrl+C to stop.`));
      await new Promise(() => {}); // Block forever
    });

  watch
    .command("providers")
    .description("Show connected observability providers and trace stats")
    .option("--agent <agentId>", "Agent ID")
    .action(async (opts: { agent?: string }) => {
      console.log(chalk.cyan("Watch Providers"));
      console.log(chalk.gray("Use `amc watch connect` to connect an observability provider."));
      console.log(chalk.gray("Supported: trace-query (old name: otlp), langfuse, helicone, datadog, webhook"));
    });

  monitor
    .command("live")
    .description("Start real-time monitoring with live assurance checks on incoming traces")
    .option("--agent <agentId>", "Agent ID")
    .option("--provider <provider>", "Observability provider", "trace-query")
    .option("--endpoint <url>", "Provider endpoint")
    .option("--project <id>", "Project namespace for this source connection")
    .option("--api-key <key>", "Provider API key (visible in ps; prefer --api-key-file)").option("--api-key-file <path>", "read the API key from this private file (or set AMC_WATCH_API_KEY)").option("--secret-key-file <path>", "Langfuse: read the secret key from this private file (or set AMC_WATCH_SECRET_KEY)")
    .option("--budget <usd>", "Cost budget in USD", "100")
    .option("--max-latency <ms>", "Max acceptable latency in ms", "30000")
    .option("--alert-severity <level>", "Alert on this severity and above", "warning")
    .action(async (opts: { agent?: string; provider?: string; endpoint?: string; project?: string; apiKey?: string; apiKeyFile?: string; secretKeyFile?: string; budget: string; maxLatency: string; alertSeverity?: string }) => {
      const [{ createObservabilityBridge }, { watchApiKey, watchSecretHeaders }] = await Promise.all([import("./watch/observabilityBridge.js"), import("./cli/argvSecret.js")]);
      const { createRealtimeAssuranceEngine} = await import("./watch/realtimeAssurance.js");
      const agentId = opts.agent ?? resolveAgentId(process.cwd());

      const bridge = createObservabilityBridge({
        workspace: process.cwd(),
        agentId,
        providers: opts.endpoint ? [{
          provider: (opts.provider ?? "trace-query") as any,
          endpoint: opts.endpoint,
          projectId: opts.project,
          apiKey: watchApiKey(opts),
          headers: watchSecretHeaders({ ...opts, provider: opts.provider ?? "trace-query" }),
        }] : [],
      });

      const engine = createRealtimeAssuranceEngine({
        workspace: process.cwd(),
        agentId,
        bridge,
        costBudgetUsd: parseFloat(opts.budget),
        maxLatencyMs: parseInt(opts.maxLatency, 10),
        alertOnSeverity: (opts.alertSeverity ?? "warning") as any,
      });

      engine.on("result", (result: { traceId: string; score: number; violations: unknown[] }) => {
        const icon = result.score === 100 ? "✅" : result.score >= 70 ? "⚠️" : "❌";
        console.log(`${icon} [${new Date().toISOString()}] Trace ${result.traceId.slice(0, 8)}... — Score: ${result.score.toFixed(0)}% — ${result.violations.length} violation(s)`);
      });
      engine.on("violation", (v: { severity: string; message: string }) => {
        const color = v.severity === "critical" ? chalk.red : v.severity === "warning" ? chalk.yellow : chalk.gray;
        console.log(color(`  [${v.severity.toUpperCase()}] ${v.message}`));
      });

      if (opts.endpoint) await bridge.start();
      engine.start();
      console.log(chalk.green(`✅ Real-time monitoring active for agent ${agentId}. Press Ctrl+C to stop.`));
      await new Promise(() => {});
    });

  const costsCmd = program.command("costs").description("Track and analyze agent costs from imported observability traces (for native sessions use `amc usage`)");

  costsCmd
    .command("show")
    .description("Show cost report for an agent")
    .option("--agent <agentId>", "Agent ID")
    .option("--window <days>", "Analysis window in days", "30")
    .option("--json", "Output as JSON")
    .action(async (opts: { agent?: string; window: string; json?: boolean }) => {
      const { createCostTracker } = await import("./observability/costTracker.js");
      const agentId = opts.agent ?? resolveAgentId(process.cwd());
      const tracker = createCostTracker({ workspace: process.cwd(), agentId });
      const report = tracker.generateReport(parseInt(opts.window, 10));
      if (opts.json) {
        console.log(JSON.stringify(report, null, 2));
      } else {
        console.log(chalk.cyan(`\n💰 Cost Report — ${agentId} (last ${opts.window} days)\n`));
        console.log(`Total Cost:       $${report.totalCostUsd.toFixed(4)}`);
        console.log(`Total Tokens:     ${report.totalTokens.toLocaleString()}`);
        console.log(`Total Calls:      ${report.totalCalls}`);
        if (!report.tokenUsageComplete && report.totalCalls) console.log(`Token subtotal:   ${report.callsWithUnknownTokens} calls lack complete usage`);
        if (report.unresolvedHistoricalCalls) console.log(`Unresolved historical rows: ${report.unresolvedHistoricalCalls} ($${report.unresolvedHistoricalUsd.toFixed(4)} excluded from subtotal)`);
        if (report.avgCostPerCall === null || report.projectedMonthlyCostUsd === null) {
          console.log(`Unpriced calls:   ${report.unpricedCalls} (dollar amounts shown are known subtotals)`);
        } else {
          console.log(`Avg Cost/Call:    $${report.avgCostPerCall.toFixed(6)}`);
          console.log(`Projected/Month:  $${report.projectedMonthlyCostUsd.toFixed(2)}`);
        }
        console.log(`Error Rate:       ${report.errorRate === null ? "not measured" : `${(report.errorRate * 100).toFixed(1)}%`}`);
        if (Object.keys(report.costByModel).length > 0) {
          console.log(chalk.cyan("\nBy Model:"));
          for (const [model, data] of Object.entries(report.costByModel)) {
            console.log(`  ${model}: $${data.costUsd.toFixed(4)} (${data.pctOfTotal.toFixed(1)}%, ${data.calls} calls)`);
          }
        }
        if (report.recommendations.length > 0) {
          console.log(chalk.yellow("\nRecommendations:"));
          for (const rec of report.recommendations) console.log(`  💡 ${rec}`);
        }
        if (report.anomalies.length > 0) {
          console.log(chalk.red("\nAnomalies:"));
          for (const a of report.anomalies) console.log(`  ⚠️ [${a.severity}] ${a.message}`);
        }
      }
    });

  const guideCmd = program.command("framework-guide").description("Framework-specific governance guidance");

  guideCmd
    .option("--framework <name>", "Framework: langchain, langgraph, crewai, openai-agents, vercel-ai, autogen, semantic-kernel, llamaindex, custom")
    .option("--list", "List supported frameworks")
    .option("--json", "Output as JSON")
    .action(async (opts: { framework?: string; list?: boolean; json?: boolean }) => {
      const { generateFrameworkGuide, listSupportedFrameworks} = await import("./guide/frameworkGuide.js");
      if (opts.list) {
        const frameworks = listSupportedFrameworks();
        console.log(chalk.cyan("\nSupported Frameworks:\n"));
        for (const fw of frameworks) {
          console.log(`  ${fw.displayName.padEnd(25)} ${fw.patternCount} governance patterns`);
        }
        return;
      }
      const fw = (opts.framework ?? "custom") as any;
      const guide = generateFrameworkGuide(fw);
      if (opts.json) {
        console.log(JSON.stringify(guide, null, 2));
      } else {
        console.log(chalk.cyan(`\n📘 Governance Guide: ${guide.displayName}\n`));
        console.log(guide.summary);
        console.log(chalk.cyan("\nQuick Wins:"));
        for (const qw of guide.quickWins) console.log(`  ✅ ${qw}`);
        console.log(chalk.cyan(`\nGovernance Patterns (${guide.patterns.length}):\n`));
        for (const p of guide.patterns) {
          const icon = p.priority === "critical" ? "🔴" : p.priority === "high" ? "🟡" : "🟢";
          console.log(`${icon} ${p.name} [${p.priority}]`);
          console.log(chalk.gray(`   ${p.description}`));
          console.log(chalk.gray(`   AMC Questions: ${p.amcQuestionsAddressed.join(", ")}\n`));
        }
      }
    });

  const rateCmd = program.command("rate").description("Rate agent run quality (thumbs up/down)");

  rateCmd
    .argument("<traceId>", "Trace ID to rate")
    .requiredOption("--score <score>", "Quality score: good | bad | neutral")
    .option("--tags <tags>", "Comma-separated tags (e.g., hallucination,slow,accurate)")
    .option("--comment <text>", "Optional comment")
    .option("--agent <agentId>", "Agent ID")
    .action(async (traceId: string, opts: { score: string; tags?: string; comment?: string; agent?: string }) => {
      const { createQualitySignalStore} = await import("./outcomes/qualitySignals.js");
      const agentId = opts.agent ?? resolveAgentId(process.cwd());
      const store = createQualitySignalStore({ workspace: process.cwd(), agentId });
      const tags = opts.tags ? opts.tags.split(",").map((t: string) => t.trim()) : [];
      const rating = store.rate(traceId, opts.score as any, tags, opts.comment);
      store.flush();
      console.log(chalk.green(`✅ Rated trace ${traceId.slice(0, 12)}... as ${opts.score}`));
      if (tags.length > 0) console.log(chalk.gray(`   Tags: ${tags.join(", ")}`));
    });

  program
    .command("quality-report")
    .description("Show quality report")
    .option("--agent <agentId>", "Agent ID")
    .option("--window <days>", "Window in days", "30")
    .option("--json", "Output as JSON")
    .action(async (opts: { agent?: string; window: string; json?: boolean }) => {
      const { createQualitySignalStore } = await import("./outcomes/qualitySignals.js");
      const agentId = opts.agent ?? resolveAgentId(process.cwd());
      const store = createQualitySignalStore({ workspace: process.cwd(), agentId });
      const report = store.generateReport(parseInt(opts.window, 10));
      if (opts.json) {
        console.log(JSON.stringify(report, null, 2));
      } else {
        console.log(chalk.cyan(`\n⭐ Quality Report — ${agentId} (last ${opts.window} days)\n`));
        console.log(`Total Ratings:     ${report.totalRatings}`);
        console.log(`Satisfaction:      ${report.satisfactionScore.toFixed(0)}%`);
        console.log(`Good:              ${report.goodPct.toFixed(1)}%`);
        console.log(`Bad:               ${report.badPct.toFixed(1)}%`);
        if (report.alerts.length > 0) {
          console.log(chalk.yellow("\nAlerts:"));
          for (const a of report.alerts) console.log(`  ⚠️ ${a}`);
        }
      }
    });

  const sessionsViewCmd = program.command("sessions").description("View and analyze user sessions");

  sessionsViewCmd
    .command("list")
    .description("List native agent-loop sessions (with resume hints) and observability sessions")
    .option("--agent <agentId>", "Agent ID")
    .option("--limit <n>", "Number of sessions", "20")
    .option("--sort <by>", "Sort: recent | quality | cost", "recent")
    .option("--json", "Output as JSON")
    .action(async (opts: { agent?: string; limit: string; sort: string; json?: boolean }) => {
      const { createSessionCorrelator } = await import("./observability/sessionCorrelator.js");
      const agentId = opts.agent ?? resolveAgentId(process.cwd());
      const sessions = createSessionCorrelator({ workspace: process.cwd(), agentId }).listSessions(parseInt(opts.limit, 10), opts.sort as "recent" | "quality" | "cost");
      if (opts.json) {
        console.log(escapeTerminalControls(JSON.stringify(sessions, null, 2)));
      } else {
        console.log(chalk.cyan(`\n📊 Sessions — ${agentId}\n`));
        const native = (await import("./setup/nativeInteractiveNavigation.js")).renderNativeSessionList(process.cwd(), agentId, parseInt(opts.limit, 10));
        console.log([chalk.bold(`Native agent-loop sessions (${native.length === 0 ? "none" : "newest first"}):`), ...native.map(line => `  ${line}`), chalk.bold("\nObservability sessions:")].join("\n"));
        if (sessions.length === 0) console.log(chalk.gray("No observability sessions tracked yet. Connect an observability provider with `amc watch connect`."));
        for (const s of sessions) {
          const icon = s.qualityScore >= 80 ? "✅" : s.qualityScore >= 50 ? "⚠️" : "❌";
          console.log(`${icon} ${s.sessionId.slice(0, 12)}... — ${s.traceCount} traces — Quality: ${s.qualityScore}% — $${s.totalCostUsd.toFixed(4)}`);
        }
      }
    });

  integrations
    .command("setup")
    .description("Generate integration config files")
    .requiredOption("--type <type>", "Integration: github-action | gitlab-ci | slack | webhook | langfuse | helicone | datadog")
    .option("--min-score <score>", "Minimum passing score for CI gates", "60")
    .option("--agent <agentId>", "Agent ID")
    .option("--output <dir>", "Output directory", ".")
    .action(async (opts: { type: string; minScore: string; agent?: string; output: string }) => {
      const { setupIntegration} = await import("./integrations/ciGate.js");
      const result = setupIntegration(
        opts.output,
        opts.type as any,
        { minScore: parseInt(opts.minScore, 10), agentId: opts.agent },
      );
      if (result.files.length > 0) console.log(chalk.green(`✅ Integration setup complete\n`)); // targets that write no file print steps only
      for (const f of result.files) console.log(chalk.gray(`  Created: ${f.path}`));
      console.log(`${result.files.length > 0 ? "\n" : ""}${result.instructions}`);
    });

  integrations
    .command("catalog")
    .description("List available integrations")
    .action(() => {
      console.log(chalk.cyan("\n🔌 Available Integrations\n"));
      const integrations = [
        { name: "github-action", desc: "GitHub Actions CI gate — block PRs below score threshold" },
        { name: "gitlab-ci", desc: "GitLab CI pipeline gate" },
        { name: "slack", desc: "Slack notifications: the slack_webhook channel of the signed .amc/integrations.yaml (setup prints the steps)" },
        { name: "webhook", desc: "HMAC-signed webhook notifications: the webhook channel of the signed .amc/integrations.yaml (setup prints the steps)" },
        { name: "langfuse", desc: "Langfuse traces through amc watch connect (setup prints the steps)" },
        { name: "helicone", desc: "Helicone traces through amc watch connect (setup prints the steps)" },
        { name: "datadog", desc: "Datadog traces through amc watch connect (setup prints the steps)" },
      ];
      for (const i of integrations) {
        console.log(`  ${chalk.white(i.name.padEnd(18))} ${chalk.gray(i.desc)}`);
      }
      console.log(chalk.gray("\nRun: amc integrations setup --type <name>"));
    });

  /* ── Enterprise Tier ─────────────────────────────────────────────── */
  const enterprise = program
    .command("enterprise")
    .description("Enterprise tier — licensing, audit export, SSO, fleet governance");

  enterprise
    .command("status")
    .description("Show whether enterprise licence verification is configured, and the licence it verifies")
    .action(async () => {
      const { enterpriseStatusCli } = await import("./enterprise/enterpriseCli.js");
      const result = enterpriseStatusCli({ workspace: process.cwd() });
      console.log(chalk.bold.white(`\n  Enterprise Status\n`));
      console.log(`  Licence verification: ${result.verificationConfigured ? chalk.green("configured") : chalk.yellow("not configured")}`);
      if (result.verificationConfigured) {
        console.log(`  License:   ${result.licenseValid ? chalk.green(result.licenseStatus) : chalk.red(result.licenseStatus)}`);
      }
      if (result.licenseValid) {
        console.log(`  Tier:      ${chalk.hex("#00ff41")(result.tierLabel)} (${result.tier})`);
        if (result.org) console.log(`  Org:       ${chalk.white(result.org)}`);
        if (result.expiresAt) console.log(`  Expires:   ${chalk.gray(result.expiresAt)}`);
        if (result.graceDaysRemaining > 0) console.log(`  Grace:     ${chalk.hex("#f59e0b")(`${result.graceDaysRemaining} days remaining`)}`);
      }
      for (const err of result.errors) console.log(`  ${chalk.yellow("note:")} ${err}`);
      console.log(chalk.gray("  An enterprise licence gates no AMC feature and never changes a result.\n"));
    });

  enterprise
    .command("activate <key>")
    .description("Activate a signed enterprise licence key, verified against a key pinned in the AMC trust list")
    .action(async (key: string) => {
      const { enterpriseActivateCli } = await import("./enterprise/enterpriseCli.js");
      const result = enterpriseActivateCli({ workspace: process.cwd(), key });
      if (result.success) {
        console.log(chalk.green(`\n  License activated — tier: ${result.tier}`));
        if (result.org) {
          console.log(chalk.white(`  Organization: ${result.org}`));
        }
        console.log(chalk.gray(`  Stored: ${result.path}\n`));
      } else {
        console.error(chalk.red(`\n  Activation refused: ${result.errors.join(", ")}\n`));
        process.exit(1);
      }
    });

  enterprise
    .command("audit-export")
    .description("Export audit trail in SIEM format")
    .requiredOption("--format <format>", "Export format: splunk | datadog | cloudtrail | azure | elasticsearch | syslog")
    .requiredOption("--output <path>", "Output file path")
    .option("--limit <count>", "Max records to export", "1000")
    .option("--signed", "Also produce a signed audit trail file")
    .action(async (opts: { format: string; output: string; limit: string; signed?: boolean }) => {
      const { enterpriseAuditExportCli } = await import("./enterprise/enterpriseCli.js");
      const validFormats = ["splunk", "datadog", "cloudtrail", "azure", "elasticsearch", "syslog"];
      if (!validFormats.includes(opts.format)) {
        console.error(chalk.red(`\n  Invalid format: ${opts.format}. Use one of: ${validFormats.join(", ")}\n`));
        process.exit(1);
        return;
      }
      const result = enterpriseAuditExportCli({
        workspace: process.cwd(),
        format: opts.format as any,
        output: opts.output,
        limit: parseInt(opts.limit, 10),
        signed: opts.signed
      });
      console.log(chalk.green(`\n  Audit export complete`));
      console.log(`  Format:  ${result.format}`);
      console.log(`  Events:  ${result.eventCount}`);
      console.log(`  Output:  ${chalk.gray(result.outputPath)}`);
      if (result.signedTrailPath) {
        console.log(`  Signed:  ${chalk.gray(result.signedTrailPath)}`);
      }
      console.log();
    });

  enterprise
    .command("usage")
    .description("Show multi-tenant usage metering and quota utilization")
    .action(async () => {
      const { generateUsageMeteringSummary } = await import("./enterprise/fleetGovernance.js");
      const summary = generateUsageMeteringSummary(process.cwd());
      console.log(chalk.bold.white(`\n  Enterprise Usage Summary\n`));
      console.log(`  Tenants:          ${summary.tenantCount}`);
      console.log(`  Total Agents:     ${summary.totalAgents}`);
      console.log(`  Total Workspaces: ${summary.totalWorkspaces}`);
      console.log(`  Diagnostic Runs:  ${summary.totalDiagnosticRuns}`);
      console.log(`  Audit Events:     ${summary.totalAuditEvents}`);
      console.log(`  Storage:          ${summary.totalStorageMb} MB`);
      if (summary.tenantBreakdown.length > 0) {
        console.log(chalk.bold.white(`\n  Per-Tenant Breakdown\n`));
        for (const t of summary.tenantBreakdown) {
          const usage = t.usage;
          const agentStr = usage ? `${usage.agentCount} agents` : chalk.gray("no usage data");
          const storageStr = usage ? `${usage.storageMb} MB` : "";
          console.log(`  ${chalk.white(t.displayName)} (${chalk.gray(t.tenantId)})`);
          console.log(`    ${agentStr}${storageStr ? `, ${storageStr}` : ""}`);
        }
      }
      console.log();
    });
}
