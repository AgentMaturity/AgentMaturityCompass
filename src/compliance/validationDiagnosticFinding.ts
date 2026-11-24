import { eventMeta, evidenceProducer } from "../claims/evidenceProvenance.js";
import type { Ledger } from "../ledger/ledger.js";
import { verifyRowIntegrity } from "../persistence/sessionStoreVerification.js";
import { extractEnvelope } from "../session/sessionTypes.js";
import type { EvidenceEvent } from "../types.js";

function policyFindingMetadata(row: EvidenceEvent): Record<string, unknown> | null {
  const meta = eventMeta(row);
  return row.event_type === "audit" && meta.source === "derived" && meta.auditType === "POLICY_VIOLATION" ? meta : null;
}

export function isDerivedPolicyFinding(row: EvidenceEvent): boolean {
  return policyFindingMetadata(row) !== null;
}

function inScope(meta: Record<string, unknown>, workspaceId: string): boolean {
  return meta.trustTier !== "SELF_REPORTED" && (meta.tenantId == null || meta.tenantId === "") &&
    (meta.workspaceId == null || meta.workspaceId === workspaceId);
}

/** Attribute an already verified diagnostic finding using exact lookups on the same ledger snapshot. */
export function attributedValidationFinding(
  row: EvidenceEvent, agentId: string, workspaceId: string, keys: string[], ledger: Ledger | null
): EvidenceEvent | null {
  const meta = policyFindingMetadata(row);
  if (!meta || !ledger || !inScope(meta, workspaceId) ||
    (meta.agentId != null && meta.agentId !== agentId) || extractEnvelope(row.meta_json)?.synthetic === true) return null;
  const { sourceSessionId, relatedEventIds } = meta;
  if (typeof sourceSessionId !== "string" || !sourceSessionId || sourceSessionId === "system" || sourceSessionId === row.session_id ||
    !Array.isArray(relatedEventIds) || relatedEventIds.length === 0 || relatedEventIds.length > 64) return null;
  const errors: string[] = [];
  for (const id of relatedEventIds) {
    if (typeof id !== "string" || !id || id.length > 256) return null;
    const source = ledger.getEventById(id);
    if (!source || source.session_id !== sourceSessionId || source.ts > row.ts ||
      evidenceProducer(source) !== "amc-runtime" || extractEnvelope(source.meta_json)?.synthetic === true) return null;
    const sourceMeta = eventMeta(source);
    if (sourceMeta.agentId !== agentId || !inScope(sourceMeta, workspaceId)) return null;
    verifyRowIntegrity(keys, source, errors);
    if (errors.length > 0) return null;
  }
  // Only the mapping input gains an agent binding. Its reference keeps the signed row's original ID and digest.
  return { ...row, meta_json: JSON.stringify({ ...meta, agentId }) };
}
