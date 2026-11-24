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

/**
 * Sessions that carry a seal. Seals that are present were already checked against their final row by the verified
 * reader (readBudgetEvents); this answers the other half: whether a seal is there at all (an interrupted write leaves a
 * signed row in an unsealed session).
 */
export function sealedSessionIds(workspace: string): ReadonlySet<string> {
  const ledger = openLedger(workspace);
  try {
    return new Set(ledger.getAllSessions().filter((session) => Boolean(session.session_seal_sig) && Boolean(session.session_final_event_hash)).map((session) => session.session_id));
  } finally {
    ledger.close();
  }
}
