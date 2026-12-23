import { z } from "zod";
import type { Incident, IncidentTransition } from "./incidentTypes.js";
import { oversightRecordPath, readOversightRecords, verifyOversightRecord, workspaceOversightPublicKeys,
  type HumanOversightRecord } from "./oversightRecord.js";
import { appendOpsAuditOnLedger } from "../ops/audit.js";
import { verifyEvidenceEventIntegrity, type Ledger } from "../ledger/ledger.js";

// An operator may write or resolve a report without being an oversight reviewer.
// Bind the audit to the signed row, leaving the incident and transition formats intact.
export function recordReportActor(ledger: Ledger, incident: Incident, actor: string, transition?: IncidentTransition): void {
  appendOpsAuditOnLedger(ledger, { auditType: transition ? "REPORT_CLOSED" : "REPORT_OPENED",
    subjectId: incident.incidentId, agentId: incident.agentId,
    payload: { actor, incidentHash: incident.incident_hash, transitionSignature: transition?.signature ?? null } });
}

const attribution = z.object({
  auditType: z.enum(["REPORT_OPENED", "REPORT_CLOSED"]), actor: z.string().min(1),
  incidentHash: z.string(), transitionSignature: z.string().nullable()
}).strict();

export function reportActors(ledger: Ledger, incident: Incident, last?: IncidentTransition): { openedBy?: string; closedBy?: string } {
  const result: { openedBy?: string; closedBy?: string } = {};
  const rows = ledger.db.prepare(`SELECT id, payload_inline FROM evidence_events
    WHERE event_type = 'audit' AND json_valid(meta_json) AND json_extract(meta_json, '$.subjectId') = ?
    AND json_extract(meta_json, '$.auditType') IN ('REPORT_OPENED','REPORT_CLOSED') ORDER BY rowid`)
    .all(incident.incidentId) as { id: string; payload_inline: string | null }[];
  for (const row of rows) {
    if (!row.payload_inline) continue;
    try {
      const data = attribution.parse(JSON.parse(row.payload_inline));
      if (data.incidentHash !== incident.incident_hash || !verifyEvidenceEventIntegrity({ ledger, eventId: row.id, requireReceipt: true }).ok) continue;
      if (data.auditType === "REPORT_OPENED") result.openedBy ??= data.actor;
      if (data.auditType === "REPORT_CLOSED" && last?.toState === "RESOLVED" && data.transitionSignature === last.signature)
        result.closedBy ??= data.actor;
    } catch { /* An unreadable audit cannot supply a person's name. */ }
  }
  return result;
}

type Review = Pick<HumanOversightRecord, "recordId" | "reviewerId" | "reviewedTs" | "decision" | "rationale" | "clockIds">;

export function reportReviews(workspace: string, incident: Incident): { reviews: Review[]; rejectedReviews: number; reviewsUnreadable?: true } {
  const reviews: Review[] = [];
  let records: HumanOversightRecord[] = [];
  try {
    records = readOversightRecords(oversightRecordPath(workspace, incident.incidentId));
    if (!records.length) return { reviews, rejectedReviews: 0 };
    const keys = workspaceOversightPublicKeys(workspace);
    let previous: HumanOversightRecord | undefined;
    for (const record of records) {
      if (record.prevRecordHash !== (previous?.recordHash ?? null) || (previous && record.reviewedTs < previous.reviewedTs)
          || !verifyOversightRecord(record, incident, keys).ok) break;
      const { recordId, reviewerId, reviewedTs, decision, rationale, clockIds } = record;
      reviews.push({ recordId, reviewerId, reviewedTs, decision, rationale, clockIds });
      previous = record;
    }
    return { reviews, rejectedReviews: records.length - reviews.length };
  } catch {
    return { reviews, rejectedReviews: records.length - reviews.length, reviewsUnreadable: true };
  }
}
