/** `amc trust pin-monitor`: the operator pins this workspace's monitor key so verified artefacts can be issued (src/trust/monitorPin.ts). */
import chalk from "chalk";
import type { Command } from "commander";
import { monitorPinStatus, PIN_MONITOR_VOUCHING, pinMonitorKey } from "./trust/monitorPin.js";
import { promptPassphrase } from "./vault/vaultCli.js";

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
      console.log(chalk.yellow(PIN_MONITOR_VOUCHING));
      try {
        const pinned = await pinMonitorKey(workspace, { ...(opts.rootKey ? { rootKeyPath: opts.rootKey } : {}),
          io: { ask: promptPassphrase, ...(opts.sessionTokenFile ? { sessionTokenFile: opts.sessionTokenFile } : {}) } });
        console.log(chalk.green(pinned.alreadyPinned ? `Already pinned; the AMC home trust list was re-signed (sequence ${pinned.sequence}), renewing its expiry.`
          : `Pinned ${pinned.fingerprint} for ledger-row in ${pinned.listPath} (list ${pinned.listId}, sequence ${pinned.sequence}).`));
        if (pinned.createdRootKey) {
          console.log(`Created a trust-list root key at ${pinned.createdRootKey} and pinned it in trust-roots.json. Keep a copy offline; whoever holds it can change what this machine trusts.`);
        }
        console.log("Rerun this command before the list expires (one year); every session start on this machine stops while it is expired.");
      } catch (error) {
        console.error(chalk.red(error instanceof Error ? error.message : String(error)));
        process.exitCode = 1;
      }
    });
}

/**
 * End of first setup (`amc init`): offer the pin to a person at a terminal who typed the vault passphrase in this init,
 * since the pin asks for it again at its own prompt; otherwise print the one command to run.
 */
export async function offerMonitorPin(workspace: string, canPrompt: boolean): Promise<void> {
  const line = "Verified artefacts (audit packets, binders, proofs, bundles, certificates) need this workspace's monitor key pinned once: run amc trust pin-monitor at a terminal.";
  if (!canPrompt) { console.log(chalk.yellow(line)); return; }
  const { default: inquirer } = await import("inquirer");
  const { pin } = await inquirer.prompt([{ type: "confirm", name: "pin", default: true,
    message: `Pin this workspace's monitor key (${monitorPinStatus(workspace).fingerprint.slice(0, 16)}…) now, so verified artefacts can be issued?` }]);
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
