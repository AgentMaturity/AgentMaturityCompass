/**
 * Detector wiring from the ledger append path (P2-26 slice A). After an audit row commits, the ledger hands it here:
 * autoDetectAndAssemble decides whether it opens an incident (deduplicated by trigger id among open incidents), the
 * incident is stored, and startIncidentClocks records which clocks apply. Only failures append a separate audit.
 */
import { recordSecurityEvent } from "../ops/metrics/metricsRegistry.js";
import type Database from "better-sqlite3";
import type { Ledger } from "../ledger/ledger.js";
import { appendOpsAuditOnLedger } from "../ops/audit.js";
import { oneLineText } from "../utils/terminalEscape.js";
import type { EvidenceEvent } from "../types.js";
import { autoDetectAndAssemble, isDetectedAuditType } from "./autoAssembly.js";
import { startIncidentClocks } from "./clockRuntime.js";
import { createIncidentStore } from "./incidentStore.js";
import type { Incident } from "./incidentTypes.js";

interface DetectorInput {
  workspace: string;
  db: Database.Database;
  agentId: string;
  event: Pick<EvidenceEvent, "id" | "ts" | "event_type" | "meta_json">;
  sign: (digestHex: string) => string;
  now?: number;
}

/** Opens and stores the incidents one committed audit row triggers, each with its clock run. */
function runIncidentDetectors(input: DetectorInput): Incident[] {
  if (input.event.event_type !== "audit") return [];
  const store = createIncidentStore(input.db);
  store.initTables();
  const now = input.now ?? Date.now();
  const incidents = autoDetectAndAssemble(input.db, input.agentId, [input.event as EvidenceEvent], input.sign, now);
  for (const incident of incidents) {
    store.insertIncident(incident);
    startIncidentClocks({ workspace: input.workspace, db: input.db, incidentId: incident.incidentId, nowTs: now, sign: input.sign });
  }
  return incidents;
}

export const DETECTOR_FAILURE = "INCIDENT_DETECTOR_FAILED";

/** Keep the original append successful even if both detection and failure reporting fail. */
export function runLedgerDetectors(
  ledger: Ledger, agentId: string,
  event: { eventId: string; eventType: string; meta: Record<string, unknown>; ts: number }, sign: (digestHex: string) => string
): void {
  if (event.eventType !== "audit" || !isDetectedAuditType(event.meta.auditType)) return;
  const { workspace, db } = ledger;
  try {
    runIncidentDetectors({ workspace, db, agentId, sign,
      event: { id: event.eventId, ts: event.ts, event_type: "audit", meta_json: JSON.stringify(event.meta) } });
  } catch {
    recordSecurityEvent("detector_failure");
    // Never export exception text. A failed audit must not leave a partial session or undo the triggering row.
    let result: string;
    try {
      const failure = db.transaction(() => appendOpsAuditOnLedger(ledger, {
        auditType: DETECTOR_FAILURE, agentId, subjectId: event.eventId, severity: "HIGH",
        payload: { triggerEventId: event.eventId }
      })).immediate();
      result = `Recorded failure audit ${failure.eventId}`;
    } catch {
      result = "AMC could not record the failure audit";
    }
    process.emitWarning(`Incident detectors failed for evidence ${oneLineText(event.eventId)}. ${result}.`, "AmcIncidentDetectorWarning");
  }
}
