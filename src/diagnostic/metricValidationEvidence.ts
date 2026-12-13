import type { ReaderTrust } from "../claims/evidenceProvenance.js";
import { createWriterSignatureVerifier } from "./writerSignature.js";
import type { EvidenceLedgerReader } from "../ledger/ledger.js";
import { hasObservabilityMetricClaim, type ObservabilityMetricEvidence } from "../score/observabilityMetricProof.js";
import type { ParsedEvidenceEvent } from "./gates.js";

interface DiagnosticMetricWindow {
  workspace: string;
  ledger: EvidenceLedgerReader;
  events: readonly ParsedEvidenceEvent[];
  reader: () => ReaderTrust;
  verifiedLedger: boolean;
  verifyStoredRow?: ObservabilityMetricEvidence["verifyRow"];
}

export function diagnosticObservabilityEvidence({
  workspace, ledger, events, reader, verifiedLedger, verifyStoredRow
}: DiagnosticMetricWindow): ObservabilityMetricEvidence | undefined {
  if (!events.some(hasObservabilityMetricClaim)) return undefined;

  // Verify the selected preimages against current row authority only after whole-ledger issuance verification.
  let verifyRow: ObservabilityMetricEvidence["verifyRow"] = () => false;
  if (verifiedLedger) {
    if (verifyStoredRow) verifyRow = verifyStoredRow;
    else {
      const check = createWriterSignatureVerifier(workspace, ledger, false);
      verifyRow = row => check(row) === "verified";
    }
  }
  return { events, verifyRow, reader };
}
