import type { ParsedEvidenceEvent } from "./gates.js";

export function extractAuditType(event: ParsedEvidenceEvent): string {
  if (event.event_type !== "audit") {
    return "";
  }
  const metaAudit = typeof event.meta.auditType === "string" ? event.meta.auditType : "";
  if (metaAudit) {
    return metaAudit;
  }
  try {
    const parsed = event.payload_inline ? JSON.parse(event.payload_inline) as Record<string, unknown> : null;
    if (parsed && typeof parsed.auditType === "string") {
      return parsed.auditType;
    }
  } catch {
    // Malformed payload_inline JSON — event contributes no audit type
  }
  return "";
}

export function buildAuditCountMap(events: ParsedEvidenceEvent[]): Map<string, number> {
  const map = new Map<string, number>();
  for (const ev of events) {
    const auditType = extractAuditType(ev);
    if (auditType) {
      map.set(auditType, (map.get(auditType) ?? 0) + 1);
    }
  }
  return map;
}

export function countAuditFromMap(map: Map<string, number>, auditType: string): number {
  return map.get(auditType) ?? 0;
}

type Finding = { auditType: string; relatedEventIds: readonly string[] };

/** Add current findings to the run-level counts only. Each mirrored gateway refusal is already an input audit. */
export function includeRunFindings(counts: Map<string, number>, events: readonly ParsedEvidenceEvent[],
  findings: readonly Finding[], missingQuestions = 0): void {
  const recorded = new Map(events.filter(e => e.event_type === "audit").map(e => [e.id, extractAuditType(e)]));
  for (const { auditType, relatedEventIds } of findings) {
    if (relatedEventIds.some(id => recorded.get(id) === auditType)) continue;
    counts.set(auditType, countAuditFromMap(counts, auditType) + 1);
  }
  if (missingQuestions) {
    const name = "ASSURANCE_EVIDENCE_MISSING";
    counts.set(name, countAuditFromMap(counts, name) + missingQuestions);
  }
}
