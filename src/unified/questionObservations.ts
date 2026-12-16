import { excludeFromLiveTraffic } from "../budgets/measuredUsage.js";
import { eventMeta, readerTrustFor } from "../claims/evidenceProvenance.js";
import { parseEvidenceEventWith } from "../diagnostic/gates.js";
import { isDiagnosticGeneratedAudit } from "../diagnostic/runVerdictReceipt.js";
import { createWriterSignatureVerifier } from "../diagnostic/writerSignature.js";
import { evidenceForSessionVerification } from "../ledger/encryption/ledgerCipher.js";
import type { Ledger } from "../ledger/ledger.js";
import { isLivenessRow } from "../ledger/sessionLiveness.js";
import type { EvidenceEvent, QuestionScoreSignedEvidenceRef } from "../types.js";

/** L1 allows declarations. CI must find a writer-signed observation from the
 * assessed agent itself. Never trust the tier or owner of a detached citation. */
export function questionObservation(workspace: string, ledger: Ledger, agentId: string) {
  const verify = createWriterSignatureVerifier(workspace, ledger, false);
  const trust = readerTrustFor(workspace);
  const checked = new Map<string, { stored: EvidenceEvent; opened: EvidenceEvent; eligible: boolean;
    end?: number; tier?: QuestionScoreSignedEvidenceRef["trustTier"] }>();
  return (ref: QuestionScoreSignedEvidenceRef, end: number) => {
    if (ref.trustTier !== "OBSERVED" && ref.trustTier !== "OBSERVED_HARDENED") return false;
    let row = checked.get(ref.evidenceId);
    if (!row) {
      const stored = ledger.getEventById(ref.evidenceId);
      if (!stored || verify(stored) !== "verified") throw new Error("Unverified observation in report history.");
      const opened = evidenceForSessionVerification(workspace, stored);
      const meta = eventMeta(opened);
      const eligible = stored.session_id !== "system" && meta.agentId === agentId
        && !isLivenessRow(opened) && !excludeFromLiveTraffic(opened, meta)
        && !isDiagnosticGeneratedAudit(opened.event_type, meta);
      row = { stored, opened, eligible };
      checked.set(ref.evidenceId, row);
    }
    // A single row can age between snapshots. Reproduce each original scoring window.
    if (!Number.isFinite(end)) throw new Error("Missing evidence window.");
    if (row.end !== end) {
      row.tier = parseEvidenceEventWith(row.opened, trust, end).trustTier;
      row.end = end;
    }
    const { stored } = row;
    if (row.tier !== ref.trustTier || stored.id !== ref.evidenceId || stored.event_hash !== ref.eventHash || stored.writer_sig !== ref.writerSig
      || stored.ts !== ref.ts || stored.session_id !== ref.sessionId || stored.event_type !== ref.eventType)
      throw new Error("Evidence citation does not match its source.");
    return row.eligible;
  };
}
