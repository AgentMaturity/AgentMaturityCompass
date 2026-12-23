import chalk from "chalk";
import type { Command } from "commander";
import { stdin } from "node:process";
import { promptPassphrase, unlockVaultInteractive, vaultStatusNow } from "../vault/vaultCli.js";
import { recoverHookAuditLatch } from "../bridge/hookAuditLatch.js";
import { unlockVault } from "../vault/vault.js";
import {
  authorizeForwardInvocation,
  getHookIntegrationStatus,
  installHookIntegration,
  removeHookIntegration,
  type HookFileChange,
  type HookIntegrationStatus,
  type HookMode,
  type HookProvider
} from "./hookIntegration.js";
import { isHookProvider } from "../bridge/hookProviders.js";
import { findPiPackage } from "./pi/piInstall.js";
import { findDshPackage } from "./dsh/dshInstall.js";
import { CLAUDE_MANAGED_SETTINGS_DIRS, findClaudeCode } from "./hookProviders/claudeCode.js";
import { claudeSettingsRefusal } from "../agent/providers/claudeCliProvider.js";
import { CODEX_NEXT_STEPS } from "./hookProviders/codex.js";
import { claudeHookSchemasFor } from "./hookProviders/claudeCodePayloads.js";
import { normalizeBridgeBase } from "./hookProviders/installFiles.js";
import { hookBridgeIssues, requireStudioBridgeBase } from "../studio/studioBridge.js";
import { verifyClaudeControl, type ClaudeControlVerification } from "./claudeHookProbe.js";
import { readStdinAll, runHookForward, type HookForwardOptions } from "./hookForwarder.js";
// The hidden `connect hooks forward` and tests still reach the forwarder through here.
export { runHookForward } from "./hookForwarder.js";
import { inspectHookActionLifecycle } from "../watch/hookActionLifecycle.js";
import { inspectHookHealth } from "../watch/hookHealthDiagnostics.js";
import { claudeCodeOnPathIssue } from "../watch/hookReleaseCheck.js";

function printControlVerification(control: ClaudeControlVerification): void {
  console.log((control.verified ? chalk.green : chalk.red)(control.summary));
  for (const blocker of control.settingsBlockers) console.log(chalk.red(`Issue: ${blocker}`));
  for (const note of control.notes) console.log(chalk.yellow(`Note: ${note}`));
}

/** Pi and Claude Code control: the claim comes from verified session registrations; sessions that ran no AMC hook are invisible. */
function printGovernance(governance: NonNullable<HookIntegrationStatus["governance"]>): void {
  console.log(`Governance: ${governance.claim} (${governance.registeredSessions} registered session(s), ${governance.qualifiedSessions} on a qualified version)`);
  console.log(chalk.gray(governance.note));
}

/** Why a Claude Code control installation will deny every action, read the way its forwarder reads it; empty when none. */
function claudeControlWarnings(workspace: string, agentId: string, bridgeUrl: string): string[] {
  let version: string | null;
  try {
    version = authorizeForwardInvocation({ workspace, provider: "claude-code", mode: "control", agentId, bridgeBase: normalizeBridgeBase(bridgeUrl),
      tokenFile: ".amc/hooks/claude-code.lease" }).claudeCodeVersion;
  } catch (error) {
    return [`the installation does not verify (${error instanceof Error ? error.message : String(error)}); the hook denies every action`];
  }
  const warnings = claudeHookSchemasFor(version) ? [] : [`${version ? `Claude Code ${version} is not a release AMC qualified` : "no Claude Code was on PATH"}, so the installation binds no qualified release and the hook denies every action; reinstall with a qualified Claude Code on PATH`];
  // The registration reads the same settings layers at SessionStart; a refusal there denies every tool call in the session.
  const settings = claudeSettingsRefusal(workspace, getHookIntegrationStatus({ workspace, provider: "claude-code" }).files.manifest, CLAUDE_MANAGED_SETTINGS_DIRS[process.platform] ?? null);
  if (settings) {
    warnings.push(`Claude Code's settings keep AMC from registering sessions (${settings}), so control denies every tool call here; `
      + `to watch without blocking, install with: amc connect hooks install --provider claude-code --mode observe --agent ${agentId}`);
  }
  return warnings;
}

/** Codex runs a project hook only after the person trusts the folder and the hook in Codex; say so every time. */
function printCodexNextSteps(): void {
  console.log("Next (in Codex, not in AMC):");
  CODEX_NEXT_STEPS.forEach((step, index) => console.log(`  ${index + 1}. ${step}`));
}

function printFileChanges(files: HookFileChange[]): void {
  for (const file of files) {
    const sensitivity = file.sensitive ? " (secret, mode 0600)" : "";
    console.log(`  ${file.action.padEnd(12)} ${file.path}${sensitivity}`);
  }
}

export function registerHookIntegrationCommands(
  connect: Command,
  activeAgent: () => string | undefined
): void {
  const hooks = connect
    .command("hooks")
    .description("Install, inspect, or remove provider-native AMC observation and control hooks");
  // Commander would answer `uninstall` with "Did you mean install?", the opposite of what the person wants.
  hooks.on("command:*", (operands: string[]) => {
    const name = String(operands[0] ?? "");
    console.error(chalk.red(`error: unknown command 'connect hooks ${name}'`));
    if (/^(uninstall|delete|disable|rm)$/i.test(name)) console.error("To take AMC's hook out again: amc connect hooks remove --provider <claude-code|gemini-cli|pi|dsh|codex>");
    console.error(`Commands here: ${hooks.commands.filter((command) => !(command as unknown as { _hidden?: boolean })._hidden).map((command) => command.name()).join(", ")}`);
    process.exitCode = 1;
  });

  hooks
    .command("install")
    .description("Install a reversible project hook for Claude Code, Gemini CLI, Pi, DSH (control) or Codex (observe)")
    .requiredOption("--provider <provider>", "claude-code|gemini-cli|pi|dsh|codex")
    .option("--mode <mode>", "observe|control", "observe")
    .option("--agent <agentId>", "agent ID (defaults to active agent)")
    .option("--bridge-url <url>", "Bridge origin (default: the Studio running in this folder)")
    .option("--ttl <ttl>", "dedicated observation lease TTL", "7d")
    .option("--rpm <rpm>", "maximum observed hook requests per minute", "120")
    .option("--dry-run", "show exact files without writing or minting a lease", false)
    .option("--json", "emit structured JSON", false)
    .option("--workspace <directory>", "absolute folder of the running AMC workspace (Claude Code or Codex, observe across folders)")
    .action(async (opts: { workspace?: string;
      provider: HookProvider;
      mode: HookMode;
      agent?: string;
      bridgeUrl?: string;
      ttl: string;
      rpm: string;
      dryRun: boolean;
      json: boolean;
    }) => {
      if (opts.workspace !== undefined) return (await import("./watchCommand.js")).runWatchCommand(opts.workspace, opts, false);
      const bridgeUrl = requireStudioBridgeBase(process.cwd(), opts.bridgeUrl); // refused before any passphrase is asked
      if (!opts.dryRun && !vaultStatusNow(process.cwd()).unlocked) {
        await unlockVaultInteractive(process.cwd());
      }
      const agentId = opts.agent ?? activeAgent() ?? "default";
      const result = installHookIntegration({
        workspace: process.cwd(),
        provider: opts.provider,
        mode: opts.mode,
        agentId,
        bridgeBase: bridgeUrl,
        ttl: opts.ttl,
        rpm: Number(opts.rpm),
        dryRun: opts.dryRun,
        // Pi and Claude Code control bind the Pi or Claude Code a person gets by running `pi` or `claude` here.
        piPackageDir: opts.provider === "pi" ? findPiPackage() ?? undefined : undefined,
        dshPackageDir: opts.provider === "dsh" ? findDshPackage() ?? undefined : undefined,
        claudeCodeBinary: opts.provider === "claude-code" && opts.mode === "control" && !opts.dryRun ? findClaudeCode() ?? undefined : undefined
      });
      const warnings = opts.provider === "claude-code" && opts.mode === "control" && !opts.dryRun ? claudeControlWarnings(process.cwd(), agentId, bridgeUrl) : [];
      if (opts.json) {
        console.log(JSON.stringify({ ...result, warnings }, null, 2));
        return;
      }
      console.log(chalk.hex("#4AEF79")(opts.dryRun ? "AMC hook install plan" : result.changed ? "AMC hook installed" : "AMC hook already installed"));
      for (const warning of warnings) console.log(chalk.yellow(`Warning: ${warning}`));
      console.log(`Provider: ${result.provider}`);
      console.log(`Mode: ${result.mode}`);
      console.log(`Hook lease: ${result.lease.scopes.join(", ")} on ${result.lease.route}`);
      if (result.lease.expiresTs) console.log(`Expires: ${new Date(result.lease.expiresTs).toISOString()}`);
      console.log("Files:");
      printFileChanges(result.files);
      console.log(result.mode === "control"
        ? "Boundary: control is loopback-only and raw provider input is never retained."
        : "Boundary: observation only; provider control decisions are unchanged.");
      if (result.provider === "pi" || result.provider === "codex" || result.mode === "control") for (const limit of result.limitations) console.log(chalk.yellow(`Limit: ${limit}`));
      if (result.provider === "codex" && !opts.dryRun) printCodexNextSteps();
      if (!opts.dryRun) console.log(chalk.gray(`To take it out again: amc connect hooks remove --provider ${result.provider}`));
    });

  hooks
    .command("status")
    .description("Verify provider config ownership, mode, signed manifest, and hook lease")
    .requiredOption("--provider <provider>", "claude-code|gemini-cli|pi|dsh|codex")
    .option("--json", "emit structured JSON", false)
    .option("--workspace <directory>", "absolute folder of the running AMC workspace (Claude Code or Codex, observe across folders)")
    .action(async (opts: { workspace?: string; provider: HookProvider; json: boolean }) => {
      const root = opts.workspace ?? process.cwd();
      if (opts.workspace !== undefined) await (await import("./watchChange.js")).liveWorkspace(root);
      const found = getHookIntegrationStatus({ workspace: root, provider: opts.provider });
      const bridgeIssues = hookBridgeIssues(root, { manifestPath: found.files.manifest, manifestValid: found.manifestValid, provider: found.provider, mode: found.mode });
      // A Claude Code that updated itself after the install: control denies its calls; say so and name observe mode.
      const onPath = found.provider === "claude-code" && found.mode === "control" ? claudeCodeOnPathIssue() : null;
      const status = { ...found, issues: [...found.issues, ...bridgeIssues, ...(onPath && !found.issues.includes(onPath) ? [onPath] : [])] };
      const control = status.provider === "claude-code" && status.mode === "control"
        ? await verifyClaudeControl({ workspace: root })
        : null;
      if (opts.json) {
        console.log(JSON.stringify(control ? { ...status, control } : status, null, 2));
      } else {
        const color = status.state === "installed" ? chalk.green : status.state === "not-installed" ? chalk.gray : chalk.yellow;
        console.log(color(`AMC hook: ${status.state}`));
        console.log(`Provider: ${status.provider}`);
        if (status.mode) console.log(`Mode: ${status.mode}`);
        console.log(`Config owned: ${status.configOwned ? "yes" : "no"}`);
        console.log(`Manifest valid: ${status.manifestValid ? "yes" : "no"}`);
        console.log(`Lease valid: ${status.leaseValid ? "yes" : "no"}`);
        if (status.governance) printGovernance(status.governance);
        if (status.expiresTs) console.log(`Expires: ${new Date(status.expiresTs).toISOString()}`);
        for (const issue of status.issues) console.log(chalk.yellow(`Issue: ${issue}`));
        if (control) printControlVerification(control);
        if (status.provider === "codex" && status.state === "installed") printCodexNextSteps();
      }
      if (!["installed", "not-installed"].includes(status.state) || control?.verified === false || bridgeIssues.length > 0) process.exitCode = 1;
    });

  hooks
    .command("health")
    .description("Verify signed hook setup and show the latest verified provider event")
    .requiredOption("--provider <provider>", "claude-code|gemini-cli|pi|dsh|codex")
    .option("--recover-latch", "owner only: first clear this workspace's hook audit latch (vault passphrase); the recovery is recorded", false)
    .option("--json", "emit structured JSON", false)
    .option("--workspace <directory>", "absolute folder of the running AMC workspace (Claude Code or Codex, observe across folders)")
    .action(async (opts: { workspace?: string; provider: string; json: boolean; recoverLatch: boolean }) => {
      const root = opts.workspace ?? process.cwd();
      if (opts.workspace !== undefined) await (await import("./watchChange.js")).liveWorkspace(root);
      if (opts.provider !== "codex" && !isHookProvider(opts.provider)) {
        const message = "provider must be claude-code, gemini-cli, pi, dsh or codex";
        if (opts.json) console.log(JSON.stringify({ ok: false, error: message }, null, 2));
        else console.error(chalk.red(message));
        process.exitCode = 2;
        return;
      }
      const workspace = root;
      const passphrase = process.env.AMC_VAULT_PASSPHRASE;
      if (!vaultStatusNow(workspace).unlocked && passphrase) {
        try {
          unlockVault(workspace, passphrase);
        } catch {
          // The diagnostic below reports unavailable evidence without exposing credential errors.
        }
      }
      const latchRecovery = opts.recoverLatch
        ? recoverHookAuditLatch({ workspace, passphrase: passphrase ?? (await promptPassphrase("Vault passphrase (owner):")) })
        : null;
      const installed = getHookIntegrationStatus({ workspace, provider: opts.provider });
      const health = inspectHookHealth({ workspace, provider: opts.provider });
      const bridgeIssues = hookBridgeIssues(workspace, { manifestPath: installed.files.manifest, manifestValid: installed.manifestValid, provider: installed.provider, mode: installed.mode });
      const control = health.provider === "claude-code" && health.mode === "control"
        ? await verifyClaudeControl({ workspace })
        : null;
      if (opts.json) {
        console.log(JSON.stringify({ ...health, ...(control ? { control } : {}), ...(latchRecovery ? { latchRecovery } : {}), ...(bridgeIssues.length > 0 ? { bridgeIssues } : {}) }, null, 2));
      } else {
        if (latchRecovery) {
          console.log(latchRecovery.recovered ? `Hook audit latch cleared (was: ${latchRecovery.reason}); recovery recorded as ${latchRecovery.eventId}. `
            + "Restart the Bridge: a running Bridge keeps the latch it holds in memory." : "Hook audit latch: not latched.");
        }
        const color = health.status === "observed"
          ? chalk.hex("#4AEF79")
          : health.status === "fail_closed"
            ? chalk.red
            : chalk.yellow;
        console.log(color(`AMC hook health: ${health.status}`));
        console.log(`Provider: ${health.provider}`);
        console.log(`Agent: ${health.agentId ?? "not bound"}`);
        console.log(`Installation: ${health.installation.state}`);
        if (health.installation.governance) printGovernance(health.installation.governance);
        console.log(`Observed events: ${health.evidence.eventCount}`);
        if (health.evidence.lastEvent) {
          console.log(`Last verified event: ${health.evidence.lastEvent.eventType}`);
          console.log(`Observed at: ${health.evidence.lastEvent.observedAt}`);
          console.log(`Action: ${health.evidence.lastEvent.actionId}`);
        }
        for (const reason of [...health.reasonCodes, ...bridgeIssues]) console.log(chalk.yellow(`Issue: ${reason}`));
        if (installed.lostObservations) console.log(chalk.yellow(`Issue: ${installed.issues.at(-1)}`));
        if (control) printControlVerification(control);
        console.log(chalk.gray(`Boundary: ${health.claimBoundary}`));
      }
      process.exitCode = health.status === "fail_closed" ? 2 : health.status === "observed" && control?.verified !== false ? 0 : 1;
    });

  hooks
    .command("remove")
    .description("Remove only the signed AMC-owned hook and revoke its lease")
    .requiredOption("--provider <provider>", "claude-code|gemini-cli|pi|dsh|codex")
    .option("--dry-run", "show exact files without changing provider config", false)
    .option("--json", "emit structured JSON", false)
    .option("--workspace <directory>", "absolute folder of the running AMC workspace (Claude Code or Codex, observe across folders)")
    .action(async (opts: { workspace?: string; provider: HookProvider; dryRun: boolean; json: boolean }) => {
      if (opts.workspace !== undefined) return (await import("./watchCommand.js")).runWatchCommand(opts.workspace, opts, true);
      if (!opts.dryRun && !vaultStatusNow(process.cwd()).unlocked) {
        await unlockVaultInteractive(process.cwd());
      }
      const result = removeHookIntegration({
        workspace: process.cwd(),
        provider: opts.provider,
        dryRun: opts.dryRun
      });
      if (opts.json) {
        console.log(JSON.stringify(result, null, 2));
        return;
      }
      console.log(chalk.hex("#4AEF79")(opts.dryRun ? "AMC hook removal plan" : result.changed ? "AMC hook removed" : "AMC hook not installed"));
      console.log(`Provider: ${result.provider}`);
      console.log("Files:");
      printFileChanges(result.files);
    });

  hooks
    .command("lifecycle")
    .description("Verify one requested, controlled, and terminal provider action lifecycle")
    .requiredOption("--agent <agentId>", "agent ID")
    .requiredOption("--action <actionId>", "provider action ID")
    .option("--json", "emit structured JSON", false)
    .action((opts: { agent: string; action: string; json: boolean }) => {
      const lifecycle = inspectHookActionLifecycle({
        workspace: process.cwd(),
        agentId: opts.agent,
        actionId: opts.action,
      });
      if (opts.json) {
        console.log(JSON.stringify(lifecycle, null, 2));
      } else {
        const color = lifecycle.valid ? chalk.hex("#4AEF79") : chalk.red;
        console.log(color(`AMC hook action: ${lifecycle.status}`));
        console.log(`Agent: ${lifecycle.agentId}`);
        console.log(`Action: ${lifecycle.actionId}`);
        console.log(`Provider: ${lifecycle.provider ?? "unverified"}`);
        console.log(`Evidence: ${lifecycle.evidenceEventIds.length} signed event(s)`);
        for (const reason of lifecycle.reasonCodes) console.log(chalk.yellow(`Issue: ${reason}`));
        if (lifecycle.authorizationMismatch) console.log(chalk.red("Authorization mismatch: the tool ran with input other than the input AMC authorized (observed, not prevented)"));
        if (lifecycle.observationConflict) console.log(chalk.red("Observation conflict: an outcome for this call was unmatched, conflicting or unverifiable"));
      }
      if (lifecycle.failClosed || lifecycle.authorizationMismatch || lifecycle.observationConflict) process.exitCode = 1;
    });

  hooks
    .command("forward", { hidden: true })
    .description("Internal provider hook observation forwarder")
    .requiredOption("--provider <provider>", "claude-code|gemini-cli")
    .option("--mode <mode>", "observe|control", "observe")
    .requiredOption("--agent <agentId>", "agent ID")
    .requiredOption("--token-file <path>", "dedicated hook lease token")
    .option("--bridge-url <url>", "Bridge origin", "http://127.0.0.1:3212")
    .option("--event <event>", "the provider hook this handler is installed for (Claude Code control answers only that hook)")
    .action(async (opts: HookForwardOptions) => {
      const outcome = await runHookForward(opts, readStdinAll);
      stdin.destroy();
      if (outcome.stderr) process.stderr.write(outcome.stderr);
      process.stdout.write(outcome.stdout);
      process.exitCode = outcome.exitCode;
    });
}
