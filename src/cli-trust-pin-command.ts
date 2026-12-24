/** `amc trust pin-monitor`: the operator pins this workspace's monitor key so verified artefacts can be issued (src/trust/monitorPin.ts). */
import chalk from "chalk";
import type { Command } from "commander";
import { monitorPinStep } from "./ledger/ledgerIssuanceVerdict.js";
import { canConfirmLocalPin, MONITOR_PIN_CHECK_LIST, monitorPinStatus, PIN_MONITOR_VOUCHING, PinDeclined, pinMonitorKey } from "./trust/monitorPin.js";
import { unlockSavedForReading } from "./vault/operatorContext.js";
import { promptPassphrase } from "./vault/vaultCli.js";

/**
 * For a folder whose vault passphrase AMC made itself: nobody ever saw it, so a typed yes at the terminal takes its place.
 * False when this folder needs the other way. `amc account` and `amc trust pin-monitor` ask the same.
 */
export async function trustKeyWithYes(workspace: string): Promise<boolean> {
  if (!canConfirmLocalPin(workspace) || monitorPinStatus(workspace).admission !== "not-pinned") return false;
  await unlockSavedForReading(workspace); // the check of the records reads their contents too
  try {
    const pinned = await pinMonitorKey(workspace, { accountConfirm: async (fingerprint) => {
      console.log("One key signs all records of this folder. This is its fingerprint:");
      console.log(fingerprint);
      console.log("Keep a copy of it outside this folder. If the fingerprint is another one some day, the key was changed.");
      const { default: inquirer } = await import("inquirer");
      return (await inquirer.prompt<{ answer: string }>([{ type: "input", name: "answer",
        message: "Type yes to trust this key on this computer. Press Enter to do it later." }])).answer;
    } });
    console.log("This computer trusts the key for one year. To renew it, type amc trust pin-monitor.");
    if (pinned.createdRootKey) console.log(`Copy this file to a safe place away from this computer. You need it to renew the trust: ${pinned.createdRootKey}`);
  } catch (error) {
    if (!(error instanceof PinDeclined)) throw error;
    console.log("You can trust the key later. Type amc account again.");
  }
  return true;
}

export function registerTrustPinCommand(trust: Command): void {
  trust
    .command("pin-monitor")
    .description("Pin this workspace's monitor key for ledger-row in the AMC home trust list (needed before any verified artefact is issued)")
    .option("--root-key <path>", "the trust-list root private key that signs the AMC home trust list (default <AMC home>/trust/root.key, created on first use)")
    .option("--session-token-file <path>", "an owner sign-in (amc approvals login) instead of typing the vault passphrase")
    .option("--status", "only show the fingerprint, where it came from and whether it is pinned")
    .action(async (opts: { rootKey?: string; sessionTokenFile?: string; status?: boolean }) => {
      const workspace = process.cwd();
      const status = monitorPinStatus(workspace);
      console.log(`Monitor key fingerprint: ${status.fingerprint}`);
      console.log(`Read from: ${status.source}`);
      console.log(`Status: ${status.how}`);
      if (opts.status) return;
      try {
        if (!opts.rootKey && !opts.sessionTokenFile && await trustKeyWithYes(workspace)) return;
        console.log(chalk.yellow(PIN_MONITOR_VOUCHING));
        if (!opts.sessionTokenFile && canConfirmLocalPin(workspace)) console.log("AMC made the passphrase of this folder itself. It stands in .amc/local-vault-passphrase.");
        const pinned = await pinMonitorKey(workspace, { ...(opts.rootKey ? { rootKeyPath: opts.rootKey } : {}),
          io: { ask: promptPassphrase, ...(opts.sessionTokenFile ? { sessionTokenFile: opts.sessionTokenFile } : {}) } });
        console.log(chalk.green(pinned.alreadyPinned ? `Already pinned; the AMC home trust list was re-signed (sequence ${pinned.sequence}), renewing its expiry.`
          : `Pinned ${pinned.fingerprint} for ledger-row in ${pinned.listPath} (list ${pinned.listId}, sequence ${pinned.sequence}).`));
        if (pinned.createdRootKey) {
          console.log(`Created a trust-list root key at ${pinned.createdRootKey} and pinned it in trust-roots.json. Keep a copy offline; whoever holds it can change what this machine trusts.`);
        }
        console.log("Rerun this command before the list expires (one year); every session start on this machine stops while it is expired.");
      } catch (error) {
        const message = error instanceof PinDeclined ? "Nothing was changed." : error instanceof Error ? error.message : String(error);
        console.error(chalk.red(message));
        // Refused only for want of a person at a terminal (confirmOperatorFactor's refusal): name the unattended route.
        if (status.admission === "not-pinned" && message.includes("must be run at an interactive terminal")) console.log(chalk.yellow(monitorPinStep(status.fingerprint)));
        process.exitCode = 1;
      }
    });
}

/** The one rule for when amc init and amc up ask about the pin: a person at a terminal who typed the vault passphrase in this command. */
export function pinPromptAllowed(typedPassphrase: boolean): boolean {
  return process.stdin.isTTY === true && typedPassphrase;
}

/**
 * End of `amc init` and `amc up`: nothing when the key is already pinned; otherwise offer the pin when pinPromptAllowed
 * (the pin asks for the passphrase again at its own prompt), or print both routes with the fingerprint.
 */
export async function offerMonitorPin(workspace: string, canPrompt: boolean, compact = false): Promise<void> {
  let status: ReturnType<typeof monitorPinStatus> | null = null;
  try { status = monitorPinStatus(workspace); } catch { /* an unreadable key still gets the step, without a fingerprint */ }
  if (status?.pinned) return;
  // A trust list that does not load (bad signature, rollback, expiry) is not "never pinned": say why, and do not offer to pin over it.
  if (status !== null && status.admission === null) { console.error(chalk.red(`Monitor key pin not checked: ${status.how}`)); return; }
  // Revoked, expired, distrusted and the rest are a decision someone made about this key: name it, never offer to pin over it.
  if (status !== null && status.admission !== "not-pinned") {
    console.error(chalk.red(`Monitor key not admitted (${status.admission}): ${status.detail ?? "no detail"}. ${MONITOR_PIN_CHECK_LIST}`));
    return;
  }
  const line = compact
    ? "Check the signing key with amc trust pin-monitor." + (process.stdout.isTTY ? "" :
      ` For scripts, set AMC_EXPECTED_MONITOR_FINGERPRINT from your separate copy.${status ? " This workspace's monitor key fingerprint is " + status.fingerprint : ""}`)
    : `Verified artefacts (audit packets, binders, proofs, bundles, certificates) need this workspace's monitor key pinned once. ${monitorPinStep(status?.fingerprint ?? null)}`;
  if (!canPrompt || status === null) { console.log(chalk.yellow(line)); return; }
  const { default: inquirer } = await import("inquirer");
  const { pin } = await inquirer.prompt([{ type: "confirm", name: "pin", default: true,
    message: `Pin this workspace's monitor key (${status.fingerprint.slice(0, 16)}…) now, so verified artefacts can be issued?` }]);
  if (!pin) { console.log(chalk.yellow(line)); return; }
  console.log(chalk.yellow(PIN_MONITOR_VOUCHING));
  // Init exported the passphrase it just took; the pin takes it typed at its own prompt, never from the environment.
  delete process.env.AMC_VAULT_PASSPHRASE;
  try {
    const pinned = await pinMonitorKey(workspace, { io: { ask: promptPassphrase } });
    console.log(chalk.green(`Pinned ${pinned.fingerprint} for ledger-row in ${pinned.listPath}.`));
    if (pinned.createdRootKey) console.log(`Created a trust-list root key at ${pinned.createdRootKey}; keep a copy offline.`);
  } catch (error) {
    console.error(chalk.red(`Not pinned: ${error instanceof Error ? error.message : String(error)}`));
    console.log(chalk.yellow(line));
  }
}
