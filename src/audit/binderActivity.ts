import { excludeFromLiveTraffic } from "../budgets/measuredUsage.js";
import { effectiveTrustTier, eventMeta, readerTrustFor } from "../claims/evidenceProvenance.js";
import { auditTypeOf, subjectRole } from "../compliance/evidenceBinding.js";
import { isDiagnosticGeneratedAudit } from "../diagnostic/runVerdictReceipt.js";
import { evidenceForSessionVerification } from "../ledger/encryption/ledgerCipher.js";
import { openLedger } from "../ledger/ledger.js";
import { listAgents } from "../fleet/registry.js";
import { captureOrgFiles, assertOrgPairsCurrent, orgPairBytes } from "../org/preparedOrgPairs.js";
import { promptLatestPackPath } from "../prompt/promptPolicyStore.js";
import { verifyWorkspacePromptPack } from "../prompt/promptPackVerifier.js";
import { sha256Hex } from "../utils/hash.js";
import type { TransparencyEntry } from "../transparency/logSchema.js";
import { nodeAgentIds, verifiedOrgMembership } from "../org/orgStore.js";
import { verifiedTransparencyLog } from "../transparency/logChain.js";
import type { EvidenceEvent } from "../types.js";
import type { AuditBinderCollectionInput } from "./binderCollector.js";

/** Membership comes from the verified organization file. Unresolved groups
 * admit no agent events. Configuration checks remain workspace-level facts. */
function organizationForActivity(workspace: string) {
  try { return verifiedOrgMembership(workspace); }
  catch { return null; }
}

const privacyFindings = new Set(["SECRET_LEAKAGE", "PII_LEAKAGE", "PROMPT_LINT_FAILED"]);

/** A positive privacy result covers only prompts checked by the signed pack lint.
 * A creation event alone, or an unrelated activity record, proves no scan. */
function promptScanRefs(workspace: string, entries: readonly TransparencyEntry[], allowed: Set<string> | null) {
  const latest = new Map(entries.filter(row => row.type === "PROMPT_PACK_CREATED").map(row => [row.agentId, row]));
  if (!latest.size) return [];
  const agents = allowed ?? new Set([...latest.keys(), ...listAgents(workspace).map(row => row.id)]);
  const refs: string[] = [];
  try {
    for (const id of agents) {
      const entry = latest.get(id);
      if (!entry || entry.artifact.kind !== "policy") return [];
      const file = promptLatestPackPath(workspace, id);
      const captured = captureOrgFiles([file, file + ".sha256"], workspace), bytes = orgPairBytes(captured, file);
      if (!bytes || sha256Hex(bytes) !== entry.artifact.sha256) return [];
      const checked = verifyWorkspacePromptPack(workspace, file);
      assertOrgPairsCurrent(captured);
      if (!checked.ok || checked.packId !== entry.artifact.id || checked.lintStatus !== "PASS") return [];
      refs.push(entry.hash);
    }
  } catch { return []; }
  return refs;
}

export function scopedAuditActivity(workspace: string, scope: AuditBinderCollectionInput["scope"],
  start: number, end: number, readOnly: boolean, ledgerValid: boolean) {
  const organization = scope.type === "AGENT" ? null : organizationForActivity(workspace);
  const allowed = scope.type === "WORKSPACE" ? null : scope.type === "AGENT" ? new Set([scope.id])
    : new Set(organization ? nodeAgentIds(organization, scope.id) : []);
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
    promptScans: promptScanRefs(workspace, transparencyEntries, allowed), organization,
    membershipKnown: allowed === null || allowed.size > 0 };
}
