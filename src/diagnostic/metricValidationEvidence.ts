import type { ReaderTrust } from "../claims/evidenceProvenance.js";
import { verifyHexDigestAny } from "../crypto/keys.js";
import { boundProviderKey } from "../keys/keyset.js";
import { createOperationalEvidenceVerifier, legacyLedgerRowKeys } from "../keys/operationalLedgerReader.js";
import { recomputeEventHash } from "../ledger/encryption/ledgerCipher.js";
import type { EvidenceLedgerReader } from "../ledger/ledger.js";
import { hasObservabilityMetricClaim, type ObservabilityMetricEvidence } from "../score/observabilityMetricProof.js";
import type { ParsedEvidenceEvent } from "./gates.js";

interface DiagnosticMetricWindow {
  workspace: string;
  ledger: EvidenceLedgerReader;
  events: readonly ParsedEvidenceEvent[];
  reader: () => ReaderTrust;
  verifiedLedger: boolean;
}

export function diagnosticObservabilityEvidence({
  workspace, ledger, events, reader, verifiedLedger
}: DiagnosticMetricWindow): ObservabilityMetricEvidence | undefined {
  if (!events.some(hasObservabilityMetricClaim)) return undefined;

  // Verify the selected preimages against current row authority only after whole-ledger issuance verification.
  let verifyRow: ObservabilityMetricEvidence["verifyRow"] = () => false;
  if (verifiedLedger) {
    try {
      const delegated = boundProviderKey(workspace, "ledger-row") !== null;
      const authority = delegated ? createOperationalEvidenceVerifier(workspace, { ledger }) : null;
      const keys = authority ? [] : legacyLedgerRowKeys(workspace);
      verifyRow = event => {
        const errors: string[] = [];
        if (recomputeEventHash(workspace, event, errors) !== event.event_hash || errors.length) return false;
        return authority ? authority([event]).length === 0 : verifyHexDigestAny(event.event_hash, event.writer_sig, keys);
      };
    } catch {
      // Unavailable signing authority leaves the gate closed.
    }
  }
  return { events, verifyRow, reader };
}
