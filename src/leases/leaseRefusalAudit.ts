import { randomUUID } from "node:crypto";
import { createWorkspaceAuditLimiter } from "../gateway/preAuthAudit.js";
import { verifyCurrentPurposeCredentialSignature } from "../keys/purposeCredentialSignature.js";
import { openLedger } from "../ledger/ledger.js";
import { sha256Hex } from "../utils/hash.js";
import type { LeasePayload } from "./leaseSchema.js";
import { readLeaseToken } from "./leaseVerifier.js";

const LEASE_REFUSED = "LEASE_REFUSED";

/** The content of a lease this workspace signed, or null. It does not say that the lease still works: that is verifyLeaseToken's answer. */
export function signedLeasePayload(workspace: string, token: string): LeasePayload | null {
  const read = readLeaseToken(token);
  if (typeof read === "string") return null;
  try {
    return verifyCurrentPurposeCredentialSignature(workspace, "lease", read.payloadBytes, read.signature) ? read.payload : null;
  } catch {
    return null;
  }
}

/** One audit row in its own sealed session. The answer never depends on it: a row that cannot be written goes to the process log. */
export function appendLeaseAudit(workspace: string, source: string, agentId: string | null, row: Record<string, unknown> & { auditType: string }): void {
  try {
    const ledger = openLedger(workspace);
    try {
      const sessionId = `${source}-${randomUUID()}`, payload = JSON.stringify(row);
      ledger.startSession({ sessionId, runtime: "unknown", binaryPath: `amc-${source}`, binarySha256: sha256Hex(`amc-${source}`) });
      ledger.appendEvidenceWithReceipt({ sessionId, runtime: "unknown", eventType: "audit", payload, inline: true, payloadExt: "json",
        meta: { ...row, trustTier: "OBSERVED" },
        receipt: { kind: "guard_check", agentId: agentId ?? "unknown", providerId: source, model: null, bodySha256: sha256Hex(Buffer.from(payload, "utf8")) } });
      ledger.sealSession(sessionId);
    } finally {
      ledger.close();
    }
  } catch (error) {
    console.error(`[${source}] ${row.auditType} could not be recorded:`, error);
  }
}

const auditsRefusal = createWorkspaceAuditLimiter<[workspace: string, source: string, agentId: string, leaseId: string]>("Leases",
  ([workspace, source, agentId, leaseId], { suppressed, windowStartTs }) =>
    appendLeaseAudit(workspace, source, agentId, { auditType: LEASE_REFUSED, severity: "MEDIUM", agentId, leaseId, suppressed, windowStartTs }));

/**
 * A lease this workspace signed and now refuses leaves a row in its signed ledger: at most ten a minute for each lease, and the count of the
 * rest in one more row. A token it never signed leaves none, so whoever reaches the port cannot write into the ledger.
 */
export function recordRefusedLease(input: { workspace: string; source: "studio" | "bridge" | "host-router" | "wire"; token: string; reason: string; path: string }): void {
  const lease = signedLeasePayload(input.workspace, input.token);
  if (lease === null) return;
  const { agentId, leaseId } = lease;
  if (!auditsRefusal([input.workspace, input.source, agentId, leaseId], LEASE_REFUSED)) return;
  appendLeaseAudit(input.workspace, input.source, agentId,
    { auditType: LEASE_REFUSED, severity: "MEDIUM", agentId, leaseId, path: input.path, reason: input.reason });
}
