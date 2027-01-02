/**
 * One-command `amc up` / `amc start` flow helpers (AMC-1486).
 *
 * Keeps first-run and returning-run startup prompt-free: resolve the vault
 * passphrase from the environment, the remembered store, an interactive
 * prompt, or non-interactive generation — then run the first 8-surface
 * baseline when the workspace has no prior assessment.
 */
import { ensureInstantVaultMode } from "../cli/instantVaultMode.js";
import { peopleState } from "../auth/firstPerson.js";
import { existsSync } from "node:fs";
import { chosenAgentId } from "../fleet/chosenAgent.js";
import chalk from "chalk";
import inquirer from "inquirer";
import { trustForUpstreams, waitingUpstreams } from "../gateway/folderUpstreams.js";
import { loadGatewayConfig } from "../gateway/config.js";
import { usersConfigPath } from "../auth/authApi.js";
import { buildDashboard } from "../dashboard/build.js";
import { agentsSetUp } from "../fleet/chosenAgent.js";
import { agentMarker } from "../vault/operatorContext.js";
import { vaultPassphraseFromEnv } from "../vault/passphraseFile.js";
import { getRememberedVaultPassphrase, rememberEnabled, rememberedLocation, rememberedStores, rememberVaultPassphrase } from "../vault/passphraseStore.js";
import { vaultExists, vaultOpensWith } from "../vault/vault.js";
import { localVaultPassphrasePath } from "../vault/localPassphrase.js";
import { pathExists, readUtf8 } from "../utils/fs.js";
import { keysetAnchoring } from "../keys/keyset.js";
import { getMode } from "../mode/mode.js";
import { newVaultPassphraseChoices, promptNewSecret, rememberOrShowOnce, shownOncePassphraseLines } from "../cli/initPassphrase.js";
import { offerMonitorPin, pinPromptAllowed } from "../cli-trust-pin-command.js";
import { assertYesHolds } from "../trust/yesEnded.js";

/** True when the person typed the passphrase in this command (amc up asks about the monitor pin by that, as amc init does). */
export async function ensureUpVaultPassphrase(workspace: string, rememberRequested: boolean, simple = false): Promise<boolean> {
  assertYesHolds(workspace);
  // LIVE-VAULT-03: AMC_VAULT_REMEMBER=0 turns the stores off, so nothing below reads, offers or writes one.
  const envOptOut = !rememberEnabled();
  const remember = rememberRequested && !envOptOut;
  // The one reader (AMC_VAULT_PASSPHRASE wins): a set file is used, or refused with its reason, and is never replaced by a
  // remembered, prompted or generated passphrase.
  if (!process.env.AMC_VAULT_PASSPHRASE && (process.env.AMC_VAULT_PASSPHRASE_FILE ?? "").trim()) {
    const fromFile = vaultPassphraseFromEnv(); // throws VaultPassphraseFileError when the file is refused or unreadable
    if (fromFile) process.env.AMC_VAULT_PASSPHRASE = fromFile;
    return false;
  }
  if (!process.env.AMC_VAULT_PASSPHRASE && remember) {
    // LIVE-VAULT-01 (D3): an agent harness's shell never starts a Studio daemon holding the remembered passphrase.
    const marker = agentMarker();
    if (marker !== null) {
      throw new Error(`This shell carries the agent marker ${marker}, so amc up does not use a remembered vault passphrase here. `
        + "Export AMC_VAULT_PASSPHRASE deliberately, or run amc up from your own terminal.");
    }
    const remembered = getRememberedVaultPassphrase(workspace);
    // A remembered passphrase that no longer opens the vault (the vault was replaced, or a wrong one was stored) is not used.
    const stale = remembered !== null && vaultExists(workspace) && !vaultOpensWith(workspace, remembered.passphrase);
    if (stale) console.log(chalk.yellow(`The passphrase remembered in ${rememberedLocation(remembered.backend)} does not open this workspace's vault, so it is not used.`));
    if (remembered && !stale) {
      process.env.AMC_VAULT_PASSPHRASE = remembered.passphrase;
      if (!simple) console.log(chalk.gray(`Vault passphrase loaded from ${rememberedLocation(remembered.backend)} (run \`amc vault forget\` to remove).`));
      return false;
    }
  }
  if (process.env.AMC_VAULT_PASSPHRASE) {
    return false;
  }
  if (process.stdin.isTTY) {
    // Use bare AMC's local setup only for the same trusted terminal. A locked vault still asks.
    if (simple && remember && (!vaultExists(workspace) || pathExists(localVaultPassphrasePath(workspace)))) {
      if (!ensureInstantVaultMode(workspace).noSign) return false;
    }
    // A vault that exists opens only with its own passphrase: offering a new one here would fail the unlock and, once
    // remembered, replace nothing useful with a wrong entry.
    // A passphrase AMC created was remembered (or shown once) as it was chosen, so only an entered or existing one is asked about.
    const exists = vaultExists(workspace);
    const typed = exists ? await askExistingVaultPassphrase(workspace) : !(await askNewVaultPassphrase(workspace, remember));
    const created = !exists && !typed;
    if (remember && !created) {
      const { rememberChoice } = await inquirer.prompt([{
        type: "confirm",
        name: "rememberChoice",
        message: "Remember this passphrase on this machine so `amc up` and other amc commands in this workspace use it? (Commands that sign governance changes still ask you to confirm.)",
        default: true
      }]);
      if (rememberChoice) {
        const saved = rememberVaultPassphrase(workspace, process.env.AMC_VAULT_PASSPHRASE as string);
        console.log(chalk.gray(`  Passphrase remembered in ${saved.location}. Run \`amc vault forget\` to remove it.`));
      }
    }
    return typed;
  }
  if ((remember || envOptOut) && vaultExists(workspace)) {
    // A new passphrase cannot open the vault that exists; remembering one would only replace the right one.
    const looked = envOptOut ? "AMC_VAULT_PASSPHRASE (remembering is disabled by AMC_VAULT_REMEMBER=0)" : `AMC_VAULT_PASSPHRASE or in ${rememberedStores()}`;
    const kept = localVaultPassphrasePath(workspace);
    throw new Error(`This workspace already has a vault, and no passphrase for it was found in ${looked}. ${pathExists(kept) ? `AMC keeps it in ${kept} and uses it only after your yes. ` : ""}`
      + "Type amc up in a terminal, and AMC opens the folder there. Without a terminal, run: export AMC_VAULT_PASSPHRASE='<the vault passphrase>', then amc up again.");
  }
  if (remember) {
    // LIVE-VAULT-03: generated only into a store that outlives this job, and never printed.
    if ((process.env.CI ?? "").length > 0 || (process.env.GITHUB_ACTIONS ?? "").length > 0) {
      throw nonInteractivePassphraseError("A CI runner's remembered store does not outlive the job, so amc up does not generate a passphrase here.");
    }
    const crypto = await import("node:crypto");
    const generated = crypto.randomBytes(16).toString("base64url");
    process.env.AMC_VAULT_PASSPHRASE = generated;
    // B1: said before storing, so a slow or failing store never leaves the operator without it.
    console.log(chalk.yellow("No vault passphrase found in a non-interactive shell; generated one for this workspace."));
    const saved = rememberVaultPassphrase(workspace, generated);
    console.log(chalk.yellow(`It is remembered in ${saved.location}. Run \`amc vault forget\` to remove it, or set AMC_VAULT_PASSPHRASE to manage it yourself.`));
    console.log(chalk.yellow("Your own terminal (same user, same AMC_HOME) unlocks from that store; export AMC_VAULT_PASSPHRASE for other hosts."));
    return false;
  }
  throw nonInteractivePassphraseError();
}

/** True when AMC created the passphrase: remembered without showing it, or (remembering off) shown once to save. */
async function askNewVaultPassphrase(workspace: string, remember: boolean): Promise<boolean> {
  console.log(chalk.bold("\n🔐 AMC Vault Setup"));
  console.log(chalk.gray("  AMC needs a passphrase to protect cryptographic keys.\n"));
  const { choice } = await inquirer.prompt([{
    type: "select",
    name: "choice",
    message: "Vault passphrase:",
    choices: newVaultPassphraseChoices(remember)
  }]);
  if (choice === "auto") {
    const crypto = await import("node:crypto");
    const created = crypto.randomBytes(16).toString("base64url");
    process.env.AMC_VAULT_PASSPHRASE = created;
    if (remember) {
      for (const line of rememberOrShowOnce(workspace, created)) console.log(chalk.gray(`  ${line}`));
    } else {
      const [lead, value] = shownOncePassphraseLines(created);
      console.log(chalk.yellow(`\n  ⚠ ${lead}`));
      console.log(chalk.bold(`${value}\n`));
    }
    return true;
  } else {
    process.env.AMC_VAULT_PASSPHRASE = await promptNewSecret("Vault passphrase", 8);
    return false;
  }
}

/**
 * The passphrase of a vault that already exists, checked against the vault before it is used. The file bare `amc` kept
 * (`.amc/local-vault-passphrase`) is offered, never taken silently: a copied or cloned folder can ship one (SH-SANDBOX-07).
 * True when the person typed it.
 */
async function askExistingVaultPassphrase(workspace: string): Promise<boolean> {
  console.log(chalk.bold("\n🔐 This workspace already has a vault"));
  console.log(chalk.gray("  AMC needs that vault's passphrase. A new one cannot open it.\n"));
  const file = localVaultPassphrasePath(workspace);
  // The gates loadLocalVaultPassphrase applies: never for an agent (marker or agent mode). A vault whose key set this
  // machine did not commit (a clone, a copy, or a 1.x vault) is offered with "no" as the default answer.
  const saved = agentMarker() === null && getMode(workspace) !== "agent" && pathExists(file) ? readUtf8(file).trim() : "";
  const anchored = keysetAnchoring(workspace).state === "committed";
  if (saved.length >= 8 && vaultOpensWith(workspace, saved)) {
    const { useSaved } = await inquirer.prompt([{
      type: "confirm",
      name: "useSaved",
      message: "The passphrase AMC saved in .amc/local-vault-passphrase opens this vault. Use it? (Answer no if this folder was copied or cloned from someone else.)",
      default: anchored
    }]);
    if (useSaved) {
      process.env.AMC_VAULT_PASSPHRASE = saved;
      return false;
    }
  }
  const { entered } = await inquirer.prompt([{
    type: "password",
    name: "entered",
    message: "Enter the vault passphrase:",
    mask: "*",
    validate: (v: string) => vaultOpensWith(workspace, v) || "That passphrase does not open this vault."
  }]);
  process.env.AMC_VAULT_PASSPHRASE = entered;
  return true;
}

function nonInteractivePassphraseError(lead?: string): Error {
  return new Error([
    ...(lead === undefined ? [] : [lead]),
    "🔐 Vault passphrase required in non-interactive shells.",
    "",
    "Option 1 — set passphrase (recommended):",
    "  export AMC_VAULT_PASSPHRASE='your-passphrase'",
    "  amc up",
    "",
    "Option 2 — first-time setup in a terminal (remembers a generated passphrase):",
    "  amc setup",
    "",
    "Option 3 — explore without signing (local demo mode):",
    "  amc up --demo",
    "  amc up --demo --dry-run"
  ].join("\n"));
}

/** The command of a card without the name "default", where it means the same agent without it. With several agents AMC asks for the name. */
function withoutDefault(workspace: string, command: string): string {
  try { return chosenAgentId(workspace) === "default" ? command.replace("--agent default ", "") : command; } catch { return command; }
}

/** Keep the displayed score on the same evidence rules as Studio. Never fall back to an older level. */
export async function printUpSummary(workspace: string, state: import("./studioState.js").StudioState,
  linked: boolean, alreadyRunning: boolean, baseline = false): Promise<boolean> {
  const { currentAgent: agentId } = state;
  if (!linked) {
    const host = state.host === "::1" ? "[::1]" : state.host;
    const message = alreadyRunning ? "AMC is already running in this folder." : "AMC is running.";
    process.stdout.write(`${message} Open http://${host}:${state.apiPort}/console\n`);
  }
  try {
    const waiting = waitingUpstreams(workspace, loadGatewayConfig(workspace));
    if (waiting.size > 0) process.stderr.write(`${trustForUpstreams(waiting)}\n`);
  } catch { /* A file that AMC cannot read is told below, with the other signed settings. */ }
  const { latestRunSummary } = await import("../diagnostic/runReportResolution.js");
  const latest = latestRunSummary(workspace, agentId);
  if (state.untrustedConfig) {
    process.stderr.write("AMC could not check some signed settings. Type amc doctor.\n");
  } else {
    // A person who never named an agent does not read a name.
    const named = agentId !== "default" || agentsSetUp(workspace).length > 1, from = named ? ` from ${agentId}` : "";
    try {
      const { listApprovalInbox } = await import("../approvals/approvalInbox.js");
      let incomplete = false;
      const rows = listApprovalInbox({ workspace, agentId, status: "PENDING",
        // After a change of the rules, AMC cannot check a finished question any more. It waits for nobody.
        onInvalidContext: ({ status, expiresTs }) => { incomplete ||= (status === "PENDING" || status === "QUORUM_MET") && expiresTs > Date.now(); } });
      if (incomplete) throw new Error();
      process.stdout.write(`${rows.length === 0 ? `Nothing${from} waits` : rows.length === 1 ? `1 request${from} waits` : `${rows.length} requests${from} wait`} for your yes.\n`);
    } catch { process.stdout.write("AMC could not check which requests need approval. Open Approvals.\n"); }
    // A first measurement that starts now prints its own next step.
    if (latest || !baseline) {
      const { surfaceCard } = await import("../surfaces/surfaceCards.js"), { says, steps: [step] } = await surfaceCard("score", { workspace, agentId, sees: "all" });
      process.stdout.write(`${named ? `${agentId}: ` : ""}${says}${step?.command === undefined ? "" : ` ${step.label}: amc ${withoutDefault(workspace, step.command)}`}\n`);
    }
  }
  if (!linked) process.stdout.write("To stop AMC, type amc down. More addresses: amc status.\n");
  return !!latest;
}

/**
 * AMC in the browser signs people in with users.yaml accounts; until the first exists, `amc up` ends by saying how to make
 * it. Without a terminal the remembered passphrase is not used (operatorContext.ts), so that shell needs the passphrase too.
 */
export function printConsoleSignInStep(workspace: string, consoleUrl: string, linked = false): void {
  if (linked) return;
  if (existsSync(usersConfigPath(workspace))) {
    try { if (peopleState(workspace) !== "first") return; }
    catch { return; }
  }
  console.log(`${chalk.bold("Sign in to AMC")} (${consoleUrl}): create your owner account once with `
    + `${chalk.bold("amc user init --username <you>")}; it asks for the password you will sign in with. Without a terminal, export `
    + "AMC_VAULT_PASSPHRASE (or set AMC_VAULT_PASSPHRASE_FILE) first, then run amc user init --username <you> --password-file <file>.");
}

/** The end of a fresh amc up: the sign-in step, then the monitor pin offer last, because the offer clears AMC_VAULT_PASSPHRASE. */
export async function finishUp(workspace: string, consoleUrl: string, typedPassphrase: boolean, linked = false): Promise<void> {
  if (linked) return;
  printConsoleSignInStep(workspace, consoleUrl);
  await offerMonitorPin(workspace, pinPromptAllowed(typedPassphrase), true);
}

export interface BaselineWorkspaceState {
  vault: { noSign: boolean; reason: string | null };
  createdWorkspace: boolean;
  createdAgentContext: boolean;
}

export async function runFirstBaselineIfNeeded(params: {
  workspace: string;
  agentId: string;
  hasLatestRun: boolean;
  baseline: boolean;
  ensureInstantWorkspace: (workspace: string, agentId: string) => BaselineWorkspaceState;
}): Promise<void> {
  if (params.hasLatestRun || !params.baseline) {
    return;
  }
  console.log(chalk.bold("\nAMC has not looked at this agent yet, so it does that now, once (amc run)."));
  try {
    const { unifiedRun, renderUnifiedResult, surfaceCards } = await import("../unified/index.js");
    const instant = params.ensureInstantWorkspace(params.workspace, params.agentId);
    const baseline = await unifiedRun({
      workspace: params.workspace,
      agentId: params.agentId,
      window: "14d",
      ci: false,
      noSign: instant.vault.noSign,
      createdWorkspace: instant.createdWorkspace,
      createdAgentContext: instant.createdAgentContext,
      vaultReason: instant.vault.reason
    });
    console.log(renderUnifiedResult(baseline, { ci: false, firstRun: true, cards: await surfaceCards({ workspace: params.workspace, agentId: params.agentId, sees: "all" }) }));
    if (baseline.diagnosticRunId) {
      // Studio built its dashboard before this first run existed; rebuild the directory it serves.
      try {
        buildDashboard({ workspace: params.workspace, agentId: params.agentId });
      } catch (error) {
        console.log(chalk.yellow(`Dashboard not refreshed: ${error instanceof Error ? error.message : String(error)}. Run \`amc dashboard build\`.`));
      }
    }
    console.log(chalk.green("\u2713 The first look is saved. The next steps stand above, under \"What to do next\"."));
  } catch (error) {
    console.log(chalk.yellow(`Baseline assessment could not run: ${error instanceof Error ? error.message : String(error)}. Run \`amc run\` manually.`));
  }
}
