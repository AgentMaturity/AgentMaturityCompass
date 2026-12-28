/** `amc trust pin-monitor`: the operator pins this workspace's monitor key so verified artefacts can be issued (src/trust/monitorPin.ts). */
import chalk from "chalk";
import type { Command } from "commander";
import { monitorPinStep } from "./ledger/ledgerIssuanceVerdict.js";
import { workspaceIsNew } from "./transparency/configWitness.js";
import { canConfirmLocalPin, MONITOR_PIN_CHECK_LIST, monitorPinStatus, PIN_DAYS, PinDeclined, pinMonitorKey, type MonitorPinStatus, type PinMonitorResult } from "./trust/monitorPin.js";
import { day, yesEnded } from "./trust/yesEnded.js";
import { ownSentence } from "./utils/terminalMarkdown.js";
import { interactiveOperator, unlockSavedForReading } from "./vault/operatorContext.js";
import { promptPassphrase } from "./vault/vaultCli.js";

const LATER = "Nothing was confirmed. You can do it later: amc trust pin-monitor";
const askPassphrase = (): Promise<string> => promptPassphrase("Passphrase of this folder:");

/** Says what a yes means, why, and how long it holds. Then the person types it: AMC never says yes to a key by itself. */
async function askForKey({ fingerprint, pinned, ended, atEnd }: Pick<MonitorPinStatus, "fingerprint" | "pinned" | "ended" | "atEnd">): Promise<string> {
  const until = day(Date.now() + PIN_DAYS * 86_400_000);
  console.log("AMC signs every record of this folder with one key. This long number is its fingerprint:");
  console.log(`\n  ${fingerprint}\n`);
  for (const line of ended !== undefined && atEnd === "not-pinned" ? [
    `Your yes for the keys on this computer ended on ${day(ended)}. AMC starts no chat here until you renew it.`,
    "This key was not among them. Did you confirm another key for this folder before? Then somebody changed it. Confirm nothing.",
    "Is this folder new, and did only you work in it? Then confirm the key now. Keep a copy of the number outside this folder.",
    `A yes now holds until ${until}. It counts for this folder, and again for every folder that you confirmed on this computer.`
  ] : ended !== undefined ? [
    `Your yes for the keys on this computer ended on ${day(ended)}. AMC starts no chat here until you renew it.`,
    "Compare the number with your copy. When they differ, somebody changed the key. Then confirm nothing.",
    `A yes now holds until ${until}. It counts again for every folder that you confirmed on this computer.`
  ] : pinned ? [
    "You confirmed this key on this computer before. Compare the number with your copy. When they differ, confirm nothing.",
    `A yes now holds for one more year, until ${until}. After that day AMC starts no chat on this computer.`
  ] : [
    "Your yes means: in this folder AMC accepts only records that are signed with this key. It then notices when somebody puts other records here.",
    "Is this folder new, and did only you work in it? Then confirm the key now. Keep a copy of the number outside this folder.",
    "Do you have a copy already? Compare the two numbers. When they differ, somebody changed the key. Then confirm nothing.",
    `Your yes holds for one year, until ${until}. Confirm the key again before that day, or AMC starts no chat on this computer.`
  ]) console.log(ownSentence(line));
  const { default: inquirer } = await import("inquirer");
  return (await inquirer.prompt<{ answer: string }>([{ type: "input", name: "answer",
    message: "Type yes to confirm this key on this computer. Press Enter to do it later." }])).answer.trim().toLowerCase();
}

function sayConfirmed({ expiresAt, createdRootKey }: Pick<PinMonitorResult, "expiresAt" | "createdRootKey">): void {
  console.log(chalk.green(ownSentence(`Confirmed. This computer accepts the key of this folder until ${day(expiresAt)}. Type amc trust pin-monitor again before that day.`)));
  if (createdRootKey === null) return;
  console.log("Copy this file to a safe place away from this computer:");
  console.log(`  ${createdRootKey}`);
  console.log(ownSentence("You need it to confirm the key again. Whoever has it can change what this computer trusts."));
}

/**
 * For a folder whose vault passphrase AMC made itself: nobody ever saw it, so a typed yes at the terminal takes its place.
 * False when this folder needs the other way. `amc account` and `amc trust pin-monitor` ask the same.
 */
export async function trustKeyWithYes(workspace: string): Promise<boolean> {
  if (!canConfirmLocalPin(workspace) || monitorPinStatus(workspace).admission !== "not-pinned") return false;
  await unlockSavedForReading(workspace); // the check of the records reads their contents too
  try {
    sayConfirmed(await pinMonitorKey(workspace, { accountConfirm: fingerprint => askForKey({ fingerprint, pinned: false }) }));
  } catch (error) {
    if (!(error instanceof PinDeclined)) throw error;
    console.log(LATER);
  }
  return true;
}

export function registerTrustPinCommand(trust: Command): void {
  trust
    .command("pin-monitor")
    .description("Confirm the key that signs the records of this folder. AMC shows it, explains it and asks for your yes. It holds for one year.")
    .option("--root-key <path>", "the file that signs the list of keys this computer trusts (default <AMC home>/trust/root.key, created on first use)")
    .option("--session-token-file <path>", "an owner sign-in (amc approvals login) instead of typing the vault passphrase")
    .option("--status", "only show the fingerprint, where it came from and whether it is confirmed")
    .action(async (opts: { rootKey?: string; sessionTokenFile?: string; status?: boolean }) => {
      if (workspaceIsNew(process.cwd())) {
        console.error(chalk.red("AMC is not set up in this folder, so it has no key to confirm. Go to a folder where you use AMC, or start here with: amc"));
        process.exitCode = 1; return;
      }
      const workspace = process.cwd(), status = monitorPinStatus(workspace), person = interactiveOperator({ workspace }).ok;
      if (opts.status || !person) {
        console.log(`Monitor key fingerprint: ${status.fingerprint}`);
        console.log(`Read from: ${status.source}`);
        console.log(`Status: ${status.how}`);
      }
      if (opts.status) return;
      try {
        const said = status.atEnd ?? status.admission;
        // Taken back, distrusted, ended by itself or meant for something else: somebody decided that about this key, and a yes does not change it.
        if (person && !status.pinned && said !== null && said !== "admitted" && said !== "not-pinned")
          throw new Error(`This computer does not accept the key of this folder: ${status.detail ?? said}. So AMC does not ask for your yes. Nothing was changed. ${MONITOR_PIN_CHECK_LIST}`);
        if (!opts.rootKey && !opts.sessionTokenFile && await trustKeyWithYes(workspace)) return;
        // Without a person, and with a list of trusted keys that cannot be read, the step below says why it refuses.
        if (person && (status.admission !== null || status.ended !== undefined) && await askForKey(status) !== "yes")
          throw new PinDeclined(status.pinned ? "Nothing was changed. Your earlier yes still holds." : LATER);
        if (!opts.sessionTokenFile && canConfirmLocalPin(workspace)) console.log("AMC made the passphrase of this folder itself. It stands in .amc/local-vault-passphrase.");
        sayConfirmed(await pinMonitorKey(workspace, { shown: status.fingerprint, ...(opts.rootKey ? { rootKeyPath: opts.rootKey } : {}),
          io: { ask: askPassphrase, ...(opts.sessionTokenFile ? { sessionTokenFile: opts.sessionTokenFile } : {}) } }));
        console.log("To check your newest chat, type: amc session check");
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (error instanceof PinDeclined) console.log(message); else console.error(chalk.red(message));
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
  if (status !== null && status.admission === null) {
    console.error(chalk.red(status.ended === undefined ? `Monitor key pin not checked: ${status.how}` : yesEnded(status.ended)));
    return;
  }
  // Revoked, expired, distrusted and the rest are a decision someone made about this key: name it, never offer to pin over it.
  if (status !== null && status.admission !== "not-pinned") {
    console.error(chalk.red(`Monitor key not admitted (${status.admission}): ${status.detail ?? "no detail"}. ${MONITOR_PIN_CHECK_LIST}`));
    return;
  }
  const line = process.stdout.isTTY ? "Confirm the key of this folder once. AMC then notices when somebody puts other records here. Type: amc trust pin-monitor"
    : compact ? `Check the signing key with amc trust pin-monitor. For scripts, set AMC_EXPECTED_MONITOR_FINGERPRINT from your separate copy.${status ? " This workspace's monitor key fingerprint is " + status.fingerprint : ""}`
    : `Verified artefacts (audit packets, binders, proofs, bundles, certificates) need this workspace's monitor key pinned once. ${monitorPinStep(status?.fingerprint ?? null)}`;
  if (!canPrompt || status === null) { console.log(chalk.yellow(line)); return; }
  if (await askForKey(status) !== "yes") { console.log(LATER); return; }
  // Init exported the passphrase it just took; the pin takes it typed at its own prompt, never from the environment.
  delete process.env.AMC_VAULT_PASSPHRASE;
  try { sayConfirmed(await pinMonitorKey(workspace, { shown: status.fingerprint, io: { ask: askPassphrase } })); }
  catch (error) {
    console.error(chalk.red(error instanceof Error ? error.message : String(error)));
    console.log(LATER);
  }
}
