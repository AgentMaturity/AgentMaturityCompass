import { join } from "node:path";
import { writeFileAtomic } from "../../utils/fs.js";
import { verifyOpsPolicySignature } from "../policy.js";
import { verifyTransparencyMerkle } from "../../transparency/merkleIndexStore.js";
import { verifiedTransparencyLog, verifyTransparencyLog, appendTransparencyEntry } from "../../transparency/logChain.js";
import { verifyLedgerForRestore, verifyLedgerIntegrity } from "../../ledger/ledgerVerification.js";
import { ledgerIssuanceVerdict } from "../../ledger/ledgerIssuanceVerdict.js";
import { openSessionsAt, verifyInstantFor } from "../../ledger/verifyAsOf.js";
import { probeUpdate } from "../../setup/updateProbe.js";
import { stageRestoreAuditHead } from "../../session/ledgerHeadAnchor.js";
import type { BackupManifest } from "./backupSchema.js";
import { openedRecords } from "./recordCheck.js";
import { appendOpsAuditEvent } from "../audit.js";
import { untrustedReasons, type TrustContext, type VerifierReportV1 } from "../../trust/index.js";
import { lockVault, unlockVault, vaultExists } from "../../vault/vault.js";
import { keysetDeclared } from "../../keys/keyset.js";

/** An informational restore note (an open session in the copy): kept in the warnings, never a reason to distrust the restore. */
export const isInfo = (warning: string): boolean => warning.startsWith("INFO: ");

/**
 * Opens the keys in the staged folder while `work` checks and signs there: they open the texts of the copy, and the row of
 * the restore is signed with them. `phraseFor` gives the passphrase of the copied folder, which is not the password of the
 * copy. Keys from before the key set need an update first, so nobody is asked for their passphrase here.
 */
export async function withCopiedKeys<T>(stage: string, phraseFor: ((stage: string) => Promise<string>) | undefined, work: () => T): Promise<T> {
  if (!phraseFor || !vaultExists(stage) || !keysetDeclared(stage)) return work();
  unlockVault(stage, await phraseFor(stage));
  try { return work(); } finally { lockVault(stage); }
}

/**
 * Verifies the staged workspace and writes its restore warning, audit row and transparency entry, all inside `stage`.
 * Files to read only (`readingOnly`) get no new row: that takes the key of the copy, which its reader may not have. For
 * the same reason their texts stay closed, and `ledger` says how many of them nobody checked.
 */
export function sealRestore(stage: string, target: string, report: VerifierReportV1, manifest: BackupManifest, source: string,
  trust: TrustContext, inspection: boolean, readingOnly = false) {
  const warnings = report.trusted ? [] : untrustedReasons(report).map((reason) => `UNTRUSTED (--allow-unpinned): ${reason}`);
  const opsSig = verifyOpsPolicySignature(stage);
  if (!opsSig.valid) {
    warnings.push(`ops policy invalid after restore: ${opsSig.reason ?? "unknown"}`);
  }
  const state = probeUpdate(stage, true);
  const earlier = state.store === "earlier" || state.notice !== null;
  const tlog = earlier ? verifiedTransparencyLog(stage, { readOnly: true }) : verifyTransparencyLog(stage);
  if (!tlog.ok) warnings.push(...tlog.errors.map((row) => `transparency: ${row}`));
  const merkle = verifyTransparencyMerkle(stage);
  if (!merkle.ok) warnings.push(...merkle.errors.map((row) => `merkle: ${row}`));
  // D-INT-7: the restored ledger is verified as of the backup's createdTs, iff the backup verified as trusted.
  const now = verifyInstantFor({ signedTs: manifest.createdTs, admitted: report.trusted });
  // M2-5: the structured verdict every issuer uses (operator's pin, payloads, quarantine), never inferred from warning text.
  const checked = inspection ? verifyLedgerIntegrity(stage, { now, trust, ...(readingOnly && { blobKeyOptional: "closed" as const }) })
    : verifyLedgerForRestore(stage, target, { now, trust });
  const opened = readingOnly ? openedRecords(stage, manifest, checked) : null;
  // The verdict stops at the first reason. What stayed closed is said beside it, so it does not hide the others.
  const verdict = ledgerIssuanceVerdict(opened?.rows ?? checked, { requireHeadAnchor: checked.headAnchor?.status === "mark-unreadable" });
  const faults = opened?.faults ?? [], sound = verdict.ok && faults.length === 0;
  // Nothing is wrong with the records of the copy itself: this computer only saw later ones in that place.
  const older = checked.headAnchor?.status === "store-shorter" && checked.errors.length === 1 && faults.length === 0;
  const ledger = { ok: sound, status: sound ? "verified" : faults.length > 0 ? "failed" : verdict.notClean ?? "failed", errors: [...verdict.errors, ...faults],
    ...(older && { older }),
    ...(opened && { locked: opened.locked, checkedBefore: opened.checkedBefore }) };
  if (checked.headAnchor?.status === "copy") {
    warnings.push("INFO: This machine has the original at another path. Keep this copy offline and verify its history before use.");
  }
  if (!ledger.ok) warnings.push(...ledger.errors.map((row) => `ledger: ${row}`));
  const open = openSessionsAt(verdict, now);
  if (open) warnings.push(`INFO: ${open}`);
  if (opened?.locked) warnings.push(`INFO: Texts that stay locked in this copy: ${opened.locked}.${opened.checkedBefore ? " AMC checked them when it made the copy." : " AMC could not check them."}`);
  if (inspection) warnings.push("Offline inspection only. Checkpoints remain bound to the source. Do not operate this copy.");
  const problems = warnings.filter((warning) => !isInfo(warning));
  if (problems.length > 0) {
    writeFileAtomic(
      join(stage, ".amc", "RESTORE_WARNING.txt"),
      ["Workspace restored but verification warnings were found:", ...warnings].join("\n"),
      0o644
    );
  }
  const result = { copy: checked.headAnchor?.status === "copy", warnings, ledger };
  if (earlier) {
    warnings.push("INFO: The records keep their earlier format. The signed copy itself is the record.");
    return { ...result, copy: true, publishHead: () => false, stagedEventHash: "" };
  }
  if (readingOnly) return { ...result, publishHead: () => false, stagedEventHash: "" };
  let stagedEventHash = "";
  const publishHead = stageRestoreAuditHead(stage, target, () => {
    const event = appendOpsAuditEvent({
      workspace: stage, auditType: "BACKUP_RESTORED",
      payload: { phase: "staged", backupId: manifest.backupId, source, target, inspection, warnings: problems.length,
        verification: { backupSignatureTrusted: report.trusted, ledger: ledger.status, transparencyLog: tlog.ok, merkle: merkle.ok } },
      severity: problems.length > 0 ? "HIGH" : "LOW"
    });
    stagedEventHash = event.eventHash;
    return event;
  });
  appendTransparencyEntry({
    workspace: stage,
    type: "BACKUP_RESTORED",
    agentId: "system",
    artifact: { kind: "policy", id: manifest.backupId, sha256: manifest.payload.payloadSha256 }
  });
  return { ...result, publishHead, stagedEventHash };
}
