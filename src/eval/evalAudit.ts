/** One sealed bookkeeping session holding signed `audit` rows: how eval runs, baselines, evaluations and judge calibrations are recorded. */
import { openLedger } from "../ledger/ledger.js";

export function appendSealedEvalAudit(workspace: string, sessionId: string, suiteSha256: string, meta: Record<string, unknown>, more: readonly Record<string, unknown>[] = []): void {
  const ledger = openLedger(workspace);
  try {
    ledger.startSession({ sessionId, runtime: "amc", binaryPath: "amc-eval-suite", binarySha256: suiteSha256 });
    for (const row of [meta, ...more]) ledger.appendEvidence({ sessionId, runtime: "amc", eventType: "audit", payload: JSON.stringify(row), payloadExt: "json", inline: true, meta: row });
    ledger.sealSession(sessionId);
  } finally {
    ledger.close();
  }
}
