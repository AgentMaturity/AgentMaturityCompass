/**
 * `amc verify --repair [--apply [--yes]]` (P0-45). Plan mode diagnoses and changes nothing. --apply moves a failing
 * evidence store into .amc/quarantine/ after a confirmation, a legal-hold check and a signing pre-flight, and writes a
 * receipt signed as REPAIR_RECEIPT; when every failure is an interrupted legacy session's missing seal it seals those
 * sessions with a signed marker instead (D-INT-8), after a typed confirmation: a stripped seal plus a deleted tail reads
 * the same, so sealing records the operator's word (SR-I1). Exit codes: 0 verified, nothing to do, or the repair done and
 * verified; 1 verification failed and nothing changed; 2 refused.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline/promises";
import chalk from "chalk";
import { openVaultForChats } from "./cli-session-list-commands.js";
import { holdVerdict, withLegalHoldLock } from "./residency/legalHoldRegistry.js";
import { prepareFileSignatureWithAuditor } from "./org/orgSigner.js";
import { KEY_PROVIDER_ERRORS, KeyProviderError } from "./keys/provider.js";
import {
  prepareVerifyRepairAsync, archivedRecordCounts, planVerifyRepair, QUARANTINE_DIR, repairArchiveNote, RepairRefused, RepairPublicationError, sealPlannedSessions,
  type HoldState, type RepairPlan, type RepairReceipt
} from "./ledger/verifyRepair.js";
import { witnessLedgerRestart } from "./transparency/configWitness.js";
import { sha256Hex } from "./utils/hash.js";
import { isVaultLockedError, VAULT_UNLOCK_PATHS } from "./vault/vaultLockedError.js";
import { oneLineText } from "./utils/terminalEscape.js";

/** All workspace data kinds and sessions; registry uncertainty remains unknown. */
function workspaceLegalHolds(workspace: string): HoldState {
  try {
    // Preserve the repair executor's existing active/none/unknown contract.
    const verdict = holdVerdict({ workspace });
    if (verdict.verdict === "held") return { state: "active", holdIds: [...verdict.holdIds] };
    if (verdict.verdict === "clear") return { state: "none" };
    return { state: "unknown", reason: verdict.reason };
  } catch (error) {
    return { state: "unknown", reason: error instanceof Error ? error.message : String(error) };
  }
}

/** Prints the archived-store note after any verdict; the note is never optional. */
export function printArchivedStoreNote(workspace: string): void {
  const note = repairArchiveNote(workspace);
  if (note) console.log(chalk.yellow(note));
}

/** CLI-03: payloads the vault keeps closed cannot be judged, so no plan that moves or seals evidence is offered. */
function printNotEvaluated(plan: RepairPlan): void {
  console.log(chalk.yellow(`Not evaluated: ${plan.payloadsNotEvaluated} record payload(s) cannot be opened here because the vault is locked`
    + " (or the key provider is unreachable). Nothing here says they were altered."));
  console.log(`No repair is proposed while they cannot be checked. Next: ${VAULT_UNLOCK_PATHS}, then run amc verify --repair again.`);
}

/** One sentence when the archive carries signed checkpoints or public log anchors; nothing for a workspace that has none. */
function ledgerRecordsSentence(files: RepairPlan["files"], verb: "move" | "moved"): string | null {
  const { checkpoints, anchors } = archivedRecordCounts(files);
  return checkpoints + anchors === 0 ? null
    : `${checkpoints} signed ledger checkpoint(s) and ${anchors} public log anchor(s) ${verb} with the ledger they describe; the next checkpoint starts a new chain at 1.`;
}

const MISSING_AFTER_CHECKPOINT = "  AMC cannot tell whether any records are missing after the last point you can verify."
  + " Verify a copy at the original path with the original monitor key.";

/** What the checkpoints of a moved folder show, and no more: they say nothing about rows after the newest one. */
function printMovedCheckpoints(movedFrom: string): void {
  const id = oneLineText(movedFrom, 64);
  console.log(chalk.yellow(`  The signed checkpoints verify under workspace ID ${id}. The newest checkpoint matches the event hash and row count at that point.`
    + ` This folder's path names another ID. Check the original location ending in workspaces/${id}.`));
  console.log(chalk.yellow(MISSING_AFTER_CHECKPOINT));
}

function printPlan(plan: RepairPlan): void {
  const counts = Object.entries(plan.errorCounts).map(([kind, count]) => `${kind} ${count}`).join(", ");
  console.log(chalk.red(`Verification FAILED (${counts})`));
  for (const error of plan.errors.slice(0, 10)) console.log(`- ${error}`);
  if (plan.errors.length > 10) console.log(chalk.gray(`  ... and ${plan.errors.length - 10} more`));
  if (plan.action === "seal_interrupted_sessions") {
    console.log("Recovery plan: every failure is an interrupted session's missing seal. --apply would append one signed interrupted-sealed marker to each and seal it:");
    for (const session of plan.sessions ?? []) {
      console.log(`  ${session.sessionId} (${session.runtime}; last signed activity ${Math.floor(session.tailAgeMs / 60_000)} min ago)`);
    }
    console.log(chalk.yellow("  Nothing signed here tells an interrupted session from a sealed one whose seal was erased and newest rows deleted:"
      + " no signed ledger checkpoint covers these sessions. Seal only sessions you know were interrupted; each marker records that amc verify --repair sealed it."));
    console.log(chalk.gray("  Confirm each writer is dead first (amc status, the tool's process): a session written to after its seal fails verification."));
    return;
  }
  for (const reason of plan.sealRefused ?? []) console.log(chalk.yellow(`Not sealing: ${reason}. A missing seal there cannot be told apart from an erased seal and deleted rows.`));
  if (plan.payloadsNotEvaluated) {
    printNotEvaluated(plan);
    return;
  }
  if (plan.movedFrom !== undefined) {
    if (plan.checkpointsMovedFrom !== undefined) printMovedCheckpoints(plan.checkpointsMovedFrom);
    console.log(plan.onlyMoved
      ? "Nothing here can be repaired or archived: the move is the only finding. Put the folder back, then run amc verify there. It checks who signed the settings, too. That is not possible at this path."
      : "Nothing here can be repaired or archived. No record failed its check, but a signed setting did. Put the folder back first, then look at that setting there.");
    return;
  }
  if (plan.action === "none") {
    console.log(plan.chainOk
      ? "The evidence chain verified; only configuration signatures failed. Re-sign those configs; the evidence needs no repair."
      : "No evidence store is present to archive. Repair cannot recover evidence that is gone.");
    return;
  }
  const total = plan.files.reduce((sum, file) => sum + file.bytes, 0);
  console.log("Recovery plan: archive the evidence store. --apply would move these files:");
  for (const file of plan.files) console.log(`  ${oneLineText(file.path, 1024)} (${file.bytes} bytes)`);
  for (const path of plan.byHand ?? []) {
    console.log(chalk.yellow(`  ${oneLineText(path, 1024)} cannot be moved safely. Inspect this entry before --apply.`));
  }
  console.log(`  ${plan.files.length} file(s), ${total} bytes, to ${QUARANTINE_DIR}/<id>/ with a signed receipt. .amc/reports and every other file stay in place.`);
  const records = ledgerRecordsSentence(plan.files, "move");
  if (records) console.log(`  ${records}`);
  if (plan.errorCounts.checkpoint_contradiction) {
    const movedFrom = onlyCheckpointAndGovernance(plan) ? plan.checkpointsMovedFrom : undefined;
    if (movedFrom !== undefined) printMovedCheckpoints(movedFrom);
    else console.log(chalk.yellow(MISSING_AFTER_CHECKPOINT));
    console.log(chalk.yellow("  Keep both copies while investigating. Archiving ends the current checkpoint chain."));
    if (movedFrom !== undefined) return;
    console.log(chalk.yellow("  If this folder was moved or copied from a path that ends in workspaces/<id>, verify it there first."
      + " If a backup holds the missing rows, restore them instead. Archive only when recovery is impossible."));
  }
  console.log(chalk.gray("  A ledger with holes cannot verify, so the whole store moves. Every original byte stays in the quarantine folder."));
}

/** Show workspace-specific advice only if the ledger verifies and no other chain error competes with it. */
function onlyCheckpointAndGovernance(plan: RepairPlan): boolean {
  return Object.keys(plan.errorCounts).every(kind => kind === "checkpoint_contradiction" || kind === "governance")
    && plan.errorCounts.checkpoint_contradiction === 1;
}

async function confirmTyped(word: "archive" | "seal", question: string, yes: boolean): Promise<boolean> {
  if (yes) return true;
  if (!process.stdin.isTTY) return false;
  const prompt = createInterface({ input: process.stdin, output: process.stdout });
  try {
    return (await prompt.question(`Type ${word} to ${question}: `)).trim() === word;
  } finally {
    prompt.close();
  }
}

const VAULT_LOCKED = `Refused: the vault is locked. ${VAULT_UNLOCK_PATHS}, then retry. Nothing was changed.`;

/** seal_interrupted_sessions --apply: after the typed confirmation, seals every planned session or none, then verifies again. */
async function applySeal(workspace: string, plan: RepairPlan, yes: boolean, expectedMonitorFingerprint?: string): Promise<number> {
  if (!await confirmTyped("seal", "append a signed interrupted-sealed marker to each session and seal it", yes)) {
    console.log(chalk.red("Refused: --apply needs the typed confirmation seal on a terminal, or --yes. Nothing has been changed."));
    return 2;
  }
  try {
    const sealed = sealPlannedSessions(workspace, plan);
    console.log(chalk.green(`Sealed ${sealed.length} interrupted session(s), each with a signed interrupted-sealed marker: ${sealed.join(", ")}`));
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    // vault.ts throws a plain Error for a locked vault, not a KeyProviderError; the sealing transaction has rolled back.
    console.log(chalk.red(isVaultLockedError(error) ? VAULT_LOCKED : `Refused: ${message}. Nothing was changed.`));
    return 2;
  }
  const after = planVerifyRepair(workspace, expectedMonitorFingerprint ? { expectedMonitorFingerprint } : {});
  if (after.verified) console.log(chalk.green("Integrity check passed after sealing."));
  else console.log(chalk.red(`Verification FAILED after sealing: ${after.errors.slice(0, 5).join("; ")}`));
  return after.verified ? 0 : 1;
}

/** The archive is complete by now, so a failure here is said and never undoes it. */
function startNextLedger(workspace: string, receipt: RepairReceipt): void {
  try {
    witnessLedgerRestart(workspace, receipt.id, sha256Hex(readFileSync(join(workspace, QUARANTINE_DIR, receipt.id, "repair-receipt.json"))));
    console.log("AMC started a new evidence ledger. Its first record and the transparency log both name this archive.");
    console.log('This machine still remembers where the archived evidence ended. To accept the new ledger, run amc session accept-head --reason "<why>" yourself in a terminal. Then run amc verify all.');
  } catch (error) {
    console.log(chalk.yellow(`The archive is complete, but AMC could not start the new evidence ledger with a record of it (${oneLineText(error instanceof Error ? error.message : String(error), 512)}).`
      + " Until that record exists, amc verify all reports that the evidence ledger and the transparency log disagree."));
  }
}

async function applyPlan(workspace: string, plan: RepairPlan, yes: boolean): Promise<number> {
  if (!await confirmTyped("archive", "move these files into quarantine", yes)) {
    console.log(chalk.red("Refused: --apply needs a typed confirmation on a terminal, or --yes. Nothing has been changed."));
    return 2;
  }
  try {
    const prepared = await prepareVerifyRepairAsync(workspace, plan, {
      legalHolds: () => workspaceLegalHolds(workspace),
      prepareSignature: (path, bytes, beforeSign) => prepareFileSignatureWithAuditor(workspace, path, bytes, "REPAIR_RECEIPT", beforeSign)
    });
    const { receipt } = withLegalHoldLock(workspace, () => prepared.apply());
    console.log(chalk.green(`Archived ${receipt.moved.length} file(s) to ${QUARANTINE_DIR}/${receipt.id}/`));
    const records = ledgerRecordsSentence(plan.files, "moved");
    if (records) console.log(records);
    console.log(`Receipt: ${QUARANTINE_DIR}/${receipt.id}/repair-receipt.json (signed as REPAIR_RECEIPT)`);
    if (receipt.moved.some((row) => row.from === ".amc/evidence.sqlite")) startNextLedger(workspace, receipt);
    console.log(chalk.gray("To go back: stop AMC, move the new .amc/evidence.sqlite files aside, move each archived file back to the path its receipt names, then run amc verify."));
    return 0;
  } catch (error) {
    const message = error instanceof RepairPublicationError ? error.message
      : error instanceof KeyProviderError && Object.hasOwn(KEY_PROVIDER_ERRORS, error.code) ? `${error.code}: repair signing refused before quarantine`
      : error instanceof RepairRefused ? "repair preconditions refused; no evidence was moved"
      : "repair preparation or publication refused; inspect the policy and retained repair plan";
    console.log(chalk.red(error instanceof RepairPublicationError ? `Repair aborted: ${message}` : `Refused: ${message}`));
    return 2;
  }
}

export async function runVerifyRepair(opts: { apply: boolean; yes: boolean; expectedMonitorFingerprint?: string }): Promise<number> {
  const workspace = process.cwd();
  await openVaultForChats(workspace, undefined, opts.apply); // a person types the passphrase here. A program names it in its environment
  const plan = planVerifyRepair(workspace, opts.expectedMonitorFingerprint ? { expectedMonitorFingerprint: opts.expectedMonitorFingerprint } : {});
  let code: number;
  if (plan.verified && plan.payloadsNotEvaluated) {
    printNotEvaluated(plan);
    console.log("Nothing has been changed.");
    code = 0; // the plain verify verdict that follows says NOT EVALUATED with its own exit code
  } else if (plan.verified) {
    console.log(chalk.green("Integrity check passed; nothing to repair. Nothing has been changed."));
    code = 0;
  } else {
    printPlan(plan);
    switch (opts.apply ? plan.action : "none") {
      case "archive_evidence_store":
        code = await applyPlan(workspace, plan, opts.yes);
        break;
      case "seal_interrupted_sessions":
        code = await applySeal(workspace, plan, opts.yes, opts.expectedMonitorFingerprint);
        break;
      default:
        console.log("Nothing has been changed.");
        if (plan.action === "archive_evidence_store") {
          console.log("Do you have a copy of this folder from before the fault? Bring that back instead, then check again.");
          console.log("If not: amc verify --repair --apply moves the record of this folder and the words of its chats to .amc/quarantine."
            + " AMC deletes nothing, begins a new record, and asks you to type archive first (--yes in scripts).");
        } else if (plan.action === "seal_interrupted_sessions") {
          console.log(chalk.gray("Run amc verify --repair --apply to seal them (asks to type seal; --yes in scripts)."));
        }
        code = 1;
    }
  }
  if (code !== 0) printArchivedStoreNote(workspace); // on success the verify verdict that follows prints it
  return code;
}
