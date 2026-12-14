import { z } from "zod";
import type { Ledger } from "../ledger/ledger.js";
import type { DiagnosticReport } from "../types.js";

export const diagnosticVerdictBinary = "amc-diagnostic-verdict";
export const diagnosticVerdictPrefix = "diagnostic-verdict-";
const auditType = "DIAGNOSTIC_RUN_FAILED";

/**
 * An audit row a diagnostic run wrote about itself (its findings, its failure receipt): AMC's own bookkeeping, not
 * evidence of what an agent did. The diagnostic and the compliance engine both leave these out of an agent's evidence.
 */
export function isDiagnosticGeneratedAudit(eventType: string, meta: Record<string, unknown>): boolean {
  if (eventType !== "audit") return false;
  // This type has only ever been written by the diagnostic. Older rows lacked a source.
  if (meta.auditType === "ASSURANCE_EVIDENCE_MISSING" || meta.auditType === "PRACTICE_V1" ||
      meta.auditType === "EXTERNAL_TARGET_V1") return true;
  return typeof meta.runId === "string" && (meta.source === "derived" || meta.source === "correlation");
}

export const diagnosticFailureReceipt = z.object({
  auditType: z.literal(auditType),
  agentId: z.string().min(1).max(256),
  runId: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/),
  reportSha256: z.string().regex(/^[a-f0-9]{64}$/),
  status: z.enum(["VALID", "INVALID"]),
  trustBoundaryViolated: z.boolean()
}).refine(receipt => receipt.status === "INVALID" || receipt.trustBoundaryViolated);

/** Record the signed verdict separately so the report's presence cannot determine the failure state. */
export function appendDiagnosticFailureReceipt(ledger: Ledger, report: DiagnosticReport): void {
  if (report.runSealSig === "unsigned" || (report.status !== "INVALID" && !report.trustBoundaryViolated)) return;
  const { agentId, runId, status, trustBoundaryViolated } = report;
  const meta = diagnosticFailureReceipt.parse({ auditType, agentId, runId, status, trustBoundaryViolated, reportSha256: report.reportJsonSha256 });
  const sessionId = `${diagnosticVerdictPrefix}${runId}`;
  ledger.startSession({ sessionId, runtime: "amc", binaryPath: diagnosticVerdictBinary, binarySha256: meta.reportSha256 });
  ledger.appendEvidenceBatch([{
    sessionId, runtime: "amc", eventType: "audit", ts: report.ts, meta: { ...meta, source: "derived" }
  }], { autoLink: false });
  ledger.sealSession(sessionId);
}
