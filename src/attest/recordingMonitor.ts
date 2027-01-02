import { loadAMCConfig } from "../workspace.js";
import { detectTrustBoundaryViolation } from "../ledger/ledger.js";
import { issuanceChecks, verifyLedgerForIssuance } from "../ledger/issuanceVerification.js";
import { resolveSessionStoreBackend } from "../persistence/openSessionEventStore.js";
import type { TrustContext } from "../trust/trustContext.js";

export function recordingMonitor(workspace: string, trust: TrustContext) {
  if (process.env.AMC_EVALUATED_AGENT === "1" || process.env.AMC_NO_SIGN === "1" || resolveSessionStoreBackend(workspace) !== "sqlite")
    throw new Error("Recording needs a signed SQLite workspace.");
  const boundary = detectTrustBoundaryViolation(workspace, loadAMCConfig(workspace));
  if (boundary.violated) throw new Error(boundary.message ?? "Recording needs signed recorder isolation.");
  const verdict = verifyLedgerForIssuance(workspace, { trust, checks: issuanceChecks(workspace) });
  const monitor = verdict.trustRoot.monitorFingerprint;
  if (!verdict.ok || !monitor || !verdict.trustRoot.anchored)
    throw new Error("Verify the signed workspace against the operator's recorder before recording a check.");
  return monitor;
}
