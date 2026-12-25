import { lstatSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { loadOpsPolicy, verifyOpsPolicySignature } from "../../ops/policy.js";
import { assertStorageAdmission } from "../../residency/checkEgress.js";
import { inCheckPass } from "../../utils/checkPass.js";
import { writeFileAtomic } from "../../utils/fs.js";

export const PROTECTED_LEDGER_MARKER = ".amc/protected-ledger";
const markerContents = "amc-protected-ledger-v1\n";

export function hasProtectedLedgerMarker(workspace: string): boolean {
  const path = join(workspace, PROTECTED_LEDGER_MARKER);
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (!stat) return false;
  if (!stat.isFile() || stat.size !== markerContents.length || readFileSync(path, "utf8") !== markerContents) {
    throw new Error("invalid protected ledger marker");
  }
  return true;
}

/** Asked up to four times for each saved text, so one check of many rows reads it once (src/utils/checkPass.ts). */
export const protectedLedgerEnabled = inCheckPass(function protectedLedgerEnabled(workspace: string): boolean {
  return hasProtectedLedgerMarker(workspace) || loadOpsPolicy(workspace).opsPolicy.encryption.protectedLedger === true;
});

export function pinProtectedLedger(workspace: string): boolean {
  if (hasProtectedLedgerMarker(workspace)) return true;
  if (!loadOpsPolicy(workspace).opsPolicy.encryption.protectedLedger) return false;
  if (!verifyOpsPolicySignature(workspace).valid) throw new Error("protected ledger requires a signed ops policy for activation");
  assertStorageAdmission(workspace);
  writeFileAtomic(join(workspace, PROTECTED_LEDGER_MARKER), markerContents, 0o600);
  return true;
}
