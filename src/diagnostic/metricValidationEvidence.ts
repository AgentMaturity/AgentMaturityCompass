import type { ReaderTrust } from "../claims/evidenceProvenance.js";
import { hasObservabilityMetricClaim, type ObservabilityMetricEvidence } from "../score/observabilityMetricProof.js";
import type { ParsedEvidenceEvent } from "./gates.js";

interface DiagnosticMetricWindow {
  events: readonly ParsedEvidenceEvent[];
  reader: () => ReaderTrust;
  verifiedLedger: boolean;
  verifyStoredRow: ObservabilityMetricEvidence["verifyRow"];
}

export function diagnosticObservabilityEvidence({
  events, reader, verifiedLedger, verifyStoredRow
}: DiagnosticMetricWindow): ObservabilityMetricEvidence | undefined {
  if (!events.some(hasObservabilityMetricClaim)) return undefined;

  // Verify the selected preimages against current row authority only after whole-ledger issuance verification.
  return { events, verifyRow: verifiedLedger ? verifyStoredRow : () => false, reader };
}
