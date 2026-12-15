import { excludeFromLiveTraffic } from "../budgets/measuredUsage.js";
import { effectiveTrustTier, eventMeta, readerTrustFor } from "../claims/evidenceProvenance.js";
import { auditTypeOf, subjectRole } from "../compliance/evidenceBinding.js";
import { isDiagnosticGeneratedAudit } from "../diagnostic/runVerdictReceipt.js";
import { evidenceForSessionVerification } from "../ledger/encryption/ledgerCipher.js";
import { openLedger } from "../ledger/ledger.js";
import { verifiedNodeAgentIds } from "../org/orgStore.js";
import { verifiedTransparencyLog } from "../transparency/logChain.js";
import type { EvidenceEvent } from "../types.js";
import type { AuditBinderCollectionInput } from "./binderCollector.js";

/** Membership comes from the verified organization file. Unresolved groups
 * admit no agent events. Configuration checks remain workspace-level facts. */
function selectedAgents(workspace: string, scope: AuditBinderCollectionInput["scope"]) {
  if (scope.type === "WORKSPACE") return null;
  if (scope.type === "AGENT") return new Set([scope.id]);
  try { return new Set(verifiedNodeAgentIds(workspace, scope.id)); }
  catch { return new Set<string>(); }
}

const privacyFindings = new Set(["SECRET_LEAKAGE", "PII_LEAKAGE", "PROMPT_LINT_FAILED"]);

export function scopedAuditActivity(workspace: string, scope: AuditBinderCollectionInput["scope"],
  start: number, end: number, readOnly: boolean, ledgerValid: boolean) {
  const allowed = selectedAgents(workspace, scope);
  const tlogVerify = verifiedTransparencyLog(workspace, { readOnly });
  const transparencyEntries = tlogVerify.ok ? tlogVerify.entries
    .filter(entry => entry.ts >= start && entry.ts <= end &&
      (!allowed || (entry.agentId !== "system" && allowed.has(entry.agentId))))
    .sort((a, b) => a.ts - b.ts) : [];
  const reader = readerTrustFor(workspace);
  const selectedWindowEvents: EvidenceEvent[] = [];
  const auditTypeRefs = new Map<string, string[]>();
  let truthguardCount = 0;
  if (ledgerValid) {
    const ledger = openLedger(workspace, readOnly ? { readonly: true } : {});
    try {
      for (const stored of ledger.getEventsBetween(start, end)) {
        if (stored.event_type !== "audit" && stored.event_type !== "output_validated") continue;
        const event = evidenceForSessionVerification(workspace, stored);
        const meta = eventMeta(event);
        const tier = effectiveTrustTier(event, reader);
        if (!tier || tier === "SELF_REPORTED" || excludeFromLiveTraffic(event, meta)
            || isDiagnosticGeneratedAudit(event.event_type, meta)) continue;
        const auditType = auditTypeOf(event);
        if (allowed) {
          if (typeof meta.agentId !== "string" || !allowed.has(meta.agentId)) continue;
          const role = subjectRole(event, meta.agentId, "agent");
          if (role !== "positive" && !(role === "violation-only" && auditType && privacyFindings.has(auditType))) continue;
        }
        selectedWindowEvents.push(stored);
        if (event.event_type === "output_validated") truthguardCount++;
        if (auditType) {
          const refs = auditTypeRefs.get(auditType) ?? [];
          refs.push(event.event_hash);
          auditTypeRefs.set(auditType, refs);
        }
      }
    } finally { ledger.close(); }
  }
  return { tlogVerify, transparencyEntries, selectedWindowEvents, auditTypeRefs, truthguardCount,
    toolDeniedCount: auditTypeRefs.get("TOOL_DENIED")?.length ?? 0,
    providerAllowlistEvents: (auditTypeRefs.get("PROVIDER_DENIED")?.length ?? 0) + (auditTypeRefs.get("MODEL_DENIED")?.length ?? 0),
    membershipKnown: allowed === null || allowed.size > 0 };
}
