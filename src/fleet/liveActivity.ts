import { excludeFromLiveTraffic } from "../budgets/measuredUsage.js";
import { readerTrustFor } from "../claims/evidenceProvenance.js";
import { parseEvidenceEventWith } from "../diagnostic/gates.js";
import { evidenceForSessionVerification } from "../ledger/encryption/ledgerCipher.js";
import { openLedger } from "../ledger/ledger.js";

/** Read the same operational events for fleet coverage and cross-agent time-window matching. */
export function fleetActivity(workspace: string, start: number, end: number) {
  const reader = readerTrustFor(workspace);
  const ledger = openLedger(workspace);
  try {
    return ledger.getEventsBetween(start, end)
      .map(row => parseEvidenceEventWith(evidenceForSessionVerification(workspace, row), reader, end))
      .filter(event => !excludeFromLiveTraffic(event, event.meta));
  } finally { ledger.close(); }
}
