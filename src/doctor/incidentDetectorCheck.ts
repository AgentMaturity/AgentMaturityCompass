import { existsSync } from "node:fs";
import { join } from "node:path";
import { verifyHexDigestAny } from "../crypto/keys.js";
import { DETECTOR_FAILURE } from "../incidents/incidentDetectors.js";
import { createIncidentStore, verifyIncidentSignature } from "../incidents/incidentStore.js";
import { incidentTransitionDigest } from "../integrations/connectorPublication.js";
import { getPurposeKeyHistory } from "../keys/signingKeys.js";
import { openLedger, type Ledger } from "../ledger/ledger.js";
import { hasTable } from "../ledger/ledgerSchema.js";
import { sha256Hex } from "../utils/hash.js";
import { canonicalize } from "../utils/json.js";
import { oneLineText } from "../utils/terminalEscape.js";
import type { DoctorCheck } from "./doctorRules.js";

interface Failure { id: string; ts: number; agentId: string; triggerId: string | null }

/** Only an explicit link to this audit followed by a signed resolution counts. Automatic correlation cannot clear it. */
function acknowledged(ledger: Ledger, failure: Failure): boolean {
  if (!hasTable(ledger.db, "causal_edges")) return false;
  const ids = ledger.db.prepare(`SELECT incident_id FROM causal_edges
    WHERE from_event_id = ? AND relationship = 'CAUSED' AND added_by = 'OWNER'`).pluck().all(failure.id) as string[];
  if (!ids.length) return false;
  const store = createIncidentStore(ledger.db);
  const keys = getPurposeKeyHistory(ledger.workspace, "ledger-row");
  return ids.some(id => {
    const incident = store.getIncident(id);
    if (!incident || incident.agentId !== failure.agentId || !verifyIncidentSignature(ledger.workspace, incident, keys)) return false;
    const closure = store.getIncidentTransitions(id).at(-1);
    if (closure?.toState !== "RESOLVED" || !verifyHexDigestAny(incidentTransitionDigest(closure), closure.signature, keys)) return false;
    return store.getCausalEdges(id).some(edge => {
      if (edge.fromEventId !== failure.id || edge.toEventId !== id || edge.relationship !== "CAUSED" || edge.addedBy !== "OWNER"
        || edge.addedTs < failure.ts || edge.addedTs > closure.ts) return false;
      const digest = sha256Hex(canonicalize({ edge_id: edge.edgeId, from_event_id: edge.fromEventId, to_event_id: edge.toEventId,
        relationship: edge.relationship, confidence: edge.confidence, evidence: edge.evidence, added_ts: edge.addedTs, added_by: edge.addedBy }));
      return verifyHexDigestAny(digest, edge.signature, keys);
    });
  });
}

/** Inspect only the ops sessions for this audit type. No vault unlock, ledger creation or live probe. */
export function incidentDetectorCheck(workspace: string): DoctorCheck | null {
  if (!existsSync(join(workspace, ".amc", "evidence.sqlite"))) return null;
  const id = "incident-detectors";
  try {
    const ledger = openLedger(workspace, { readonly: true });
    try {
      const prefix = `ops-${DETECTOR_FAILURE.toLowerCase()}`;
      const failures = ledger.db.prepare(`SELECT id, ts, json_extract(meta_json, '$.subjectId') AS triggerId,
        json_extract(meta_json, '$.agentId') AS agentId
        FROM evidence_events WHERE session_id >= ? AND session_id < ? AND event_type = 'audit'
        AND json_extract(meta_json, '$.auditType') = ? ORDER BY rowid DESC`)
        .all(`${prefix}-`, `${prefix}.`, DETECTOR_FAILURE) as Failure[];
      if (!failures.length) return null;
      const failure = failures.find(row => !acknowledged(ledger, row));
      if (!failure) return { id, status: "INFO", message: "All recorded detector failures have workspace-signed incident resolutions. This does not verify the person's role or retest detection." };
      return { id, status: "FAIL",
        message: `Incident detection failed for agent ${oneLineText(failure.agentId ?? "unknown")}, evidence ${oneLineText(failure.triggerId ?? "unknown")} (audit ${oneLineText(failure.id)}). An incident or clock may be missing.`,
        fixHint: "Review the triggering evidence and clocks. Link the failure audit to an incident and close it after resolution. See docs/REGULATORY_RUNTIME.md." };
    } finally { ledger.close(); }
  } catch {
    return { id, status: "FAIL", message: "Could not check the incident detector audit history.",
      fixHint: "Check access to the workspace ledger and run amc verify." };
  }
}
