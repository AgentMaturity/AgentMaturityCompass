import { relative } from "node:path";
import { z } from "zod";
import { approvalRequestBindingDigest, verifyArtifactBytes } from "../approvals/approvalChainStore.js";
import { approvalDecisionSchema, approvalRequestSchema } from "../approvals/approvalSchemas.js";
import { verifyHexDigestAny } from "../crypto/keys.js";
import { incidentTransitionDigest } from "../integrations/connectorPublication.js";
import { getAgentPaths } from "../fleet/paths.js";
import { computeIncidentHash, createIncidentStore, verifyIncidentSignature } from "../incidents/incidentStore.js";
import type { Incident } from "../incidents/incidentTypes.js";
import { legacyLedgerRowKeys } from "../keys/operationalLedgerReader.js";
import { openLedger } from "../ledger/ledger.js";
import { hasTable } from "../ledger/ledgerSchema.js";
import type { EvidenceEvent } from "../types.js";
import { containedExists, readContained } from "../utils/containedFs.js";
import { inMonitoringPeriod, monitoringMeta, type MonitoringGap, type MonitoringScope } from "./monitoringEvidence.js";
import { updateGrantStream } from "./nativeUpdateJournal.js";
import { listApprovalEvidenceFiles } from "./updateEvidenceFiles.js";

const MAX_APPROVAL_FILES = 20_000;
const MAX_APPROVAL_BYTES = 128 * 1024;
const MAX_INCIDENTS = 10_000;
const MAX_INCIDENT_CHARS = 128 * 1024;

type Activity = { approvalId: string; ts: number; kind: "requested" | "granted" | "refused" | "expired" };

function readApprovalFiles<Row>(input: { scope: MonitoringScope; dir: string; parse: (data: unknown) => Row;
  idOf: (row: Row) => string; agentOf: (row: Row) => string; gaps: MonitoringGap[] }): Row[] {
  const { scope, dir, gaps } = input;
  try {
    const names = listApprovalEvidenceFiles(scope.workspace, dir, MAX_APPROVAL_FILES).sort();
    const bodies = new Set(names.filter(name => name.endsWith(".json")));
    for (const name of names) {
      if (name.endsWith(".json.sig") && !bodies.has(name.slice(0, -4))) {
        gaps.push({ evidenceKind: "approval", id: name.slice(0, -9), reason: "signed approval body is missing" });
      }
    }
    return [...bodies].flatMap(name => {
      const id = name.slice(0, -5), path = `${dir}/${name}`;
      try {
        const bytes = readContained(scope.workspace, path, MAX_APPROVAL_BYTES);
        const sidecar = readContained(scope.workspace, `${path}.sig`, MAX_APPROVAL_BYTES);
        if (!verifyArtifactBytes(scope.workspace, bytes, sidecar).valid) throw new Error("Approval signature did not verify");
        const row = input.parse(JSON.parse(bytes.toString("utf8")));
        if (input.idOf(row) !== id || input.agentOf(row) !== scope.agentId) throw new Error("Approval file did not match its identity");
        return [row];
      } catch { gaps.push({ evidenceKind: "approval", id, reason: "approval artifact did not verify" }); return []; }
    });
  } catch { gaps.push({ evidenceKind: "approval", id: null, reason: "approval inventory could not be read within report limits" }); return []; }
}

const APPROVAL_AUDITS = new Map<unknown, Activity["kind"]>([
  ["APPROVAL_REQUEST_CREATED", "requested"], ["APPROVAL_REQUESTED", "requested"],
  ["APPROVAL_QUORUM_MET", "granted"], ["APPROVAL_DENIED", "refused"], ["APPROVAL_EXPIRED", "expired"]
]);
const recordedGrant = z.object({
  schema: z.literal("amc.native-update-grant-change/v1"),
  change: z.literal("grant"),
  grant: z.object({
    approvalId: approvalRequestSchema.shape.approvalRequestId.max(1024),
    approvedAt: z.number().int(),
    requestDigestSha256: z.string().regex(/^[a-f0-9]{64}$/),
    approvers: z.array(z.object({
      decisionId: approvalDecisionSchema.shape.approvalDecisionId.max(1024),
      userId: approvalDecisionSchema.shape.userId,
      decisionTs: approvalDecisionSchema.shape.decisionTs
    })).min(1)
  })
});

function recordedApprovals(scope: MonitoringScope, rows: readonly EvidenceEvent[]) {
  const seen = new Map<string, Activity>();
  const grants = new Map<string, z.infer<typeof recordedGrant>["grant"]>();
  const grantType = updateGrantStream(scope.agentId).auditType;
  const mark = (approvalId: string, kind: Activity["kind"], ts: number) => {
    const key = `${approvalId}:${kind}`;
    const prior = seen.get(key);
    if (prior === undefined || ts < prior.ts) seen.set(key, { approvalId, kind, ts });
  };
  for (const row of rows) {
    if (row.event_type !== "audit" || !inMonitoringPeriod(scope, row.ts)) continue;
    const meta = monitoringMeta(row);
    if (meta.agentId !== scope.agentId) continue;
    if (meta.auditType === grantType) {
      const parsed = recordedGrant.safeParse(meta);
      if (parsed.success && parsed.data.grant.approvedAt <= row.ts) {
        const grant = parsed.data.grant;
        grants.set(grant.approvalId, grant);
        mark(grant.approvalId, "granted", row.ts);
      }
      continue;
    }
    const approvalId = meta.approvalRequestId, kind = APPROVAL_AUDITS.get(meta.auditType);
    if (typeof approvalId === "string" && approvalId.length > 0 && approvalId.length <= 1024 && kind !== undefined) mark(approvalId, kind, row.ts);
  }
  return { seen, grants, mark };
}

export function monitoringApprovals(scope: MonitoringScope, gaps: MonitoringGap[], rows: readonly EvidenceEvent[]): Activity[] {
  const { seen, grants, mark } = recordedApprovals(scope, rows);
  // Historical files can explain missing evidence, but only a linked audit contributes to the counts.
  const base = relative(scope.workspace, getAgentPaths(scope.workspace, scope.agentId).rootDir).split("\\").join("/");
  const requests = readApprovalFiles({ scope, dir: `${base}/approvals/requests`, parse: data => approvalRequestSchema.parse(data),
    idOf: row => row.approvalRequestId, agentOf: row => row.agentId, gaps });
  const decisions = readApprovalFiles({ scope, dir: `${base}/approvals/decisions`, parse: data => approvalDecisionSchema.parse(data),
    idOf: row => row.approvalDecisionId, agentOf: row => row.agentId, gaps });
  for (const request of requests) {
    if (inMonitoringPeriod(scope, request.createdTs) && !seen.has(`${request.approvalRequestId}:requested`)) {
      if (grants.get(request.approvalRequestId)?.requestDigestSha256 === approvalRequestBindingDigest(request)) {
        mark(request.approvalRequestId, "requested", request.createdTs);
      } else {
        gaps.push({ evidenceKind: "approval", id: request.approvalRequestId, reason: "approval request has no verified ledger record in the period" });
      }
    }
    if (inMonitoringPeriod(scope, request.expiresTs + 1) && request.status === "EXPIRED" && !seen.has(`${request.approvalRequestId}:expired`)) {
      gaps.push({ evidenceKind: "approval", id: request.approvalRequestId, reason: "approval expiration has no verified ledger record in the period" });
    }
  }
  for (const decision of decisions) {
    if (!inMonitoringPeriod(scope, decision.decisionTs)) continue;
    const grant = grants.get(decision.approvalRequestId);
    if (grant?.requestDigestSha256 === decision.requestDigestSha256 && grant?.approvers.some(approver =>
      approver.decisionId === decision.approvalDecisionId && approver.decisionTs === decision.decisionTs && approver.userId === decision.userId)) continue;
    gaps.push({ evidenceKind: "approval", id: decision.approvalDecisionId, reason: "individual approval decision has no verified ledger binding" });
  }
  return [...seen.values()].sort((a, b) => a.ts - b.ts || a.approvalId.localeCompare(b.approvalId) || a.kind.localeCompare(b.kind));
}

export function monitoringIncidents(scope: MonitoringScope, gaps: MonitoringGap[]) {
  try {
    if (!containedExists(scope.workspace, ".amc/evidence.sqlite")) return [];
    containedExists(scope.workspace, ".amc/evidence.sqlite-wal");
    containedExists(scope.workspace, ".amc/evidence.sqlite-shm");
    const ledger = openLedger(scope.workspace, { readonly: true });
    try {
      if (!hasTable(ledger.db, "incidents")) return [];
      const store = createIncidentStore(ledger.db);
      const keys = legacyLedgerRowKeys(scope.workspace);
      const size = ledger.db.prepare(`SELECT length(title) + length(description) + length(trigger_id) + length(root_cause_claim_ids_json)
        + length(affected_question_ids_json) + length(causal_edges_json) + length(timeline_event_ids_json) + length(signature)
        + coalesce(length(postmortem_ref), 0) AS size FROM incidents WHERE incident_id = ?`);
      const verified = new Map<string, Incident | null>();
      const read = (id: string): Incident | null => {
        if (verified.has(id)) return verified.get(id)!;
        let incident: Incident | null = null;
        try {
          const bytes = (size.get(id) as { size: number } | undefined)?.size;
          const candidate = bytes !== undefined && bytes <= MAX_INCIDENT_CHARS ? store.getIncident(id) : null;
          if (candidate?.agentId === scope.agentId && computeIncidentHash(candidate) === candidate.incident_hash
            && (verifyIncidentSignature(scope.workspace, candidate, keys)
              // Older POST /incidents signed the recomputed incident hash directly.
              || (candidate.triggerType === "MANUAL" && candidate.triggerId === "manual"
                && verifyHexDigestAny(candidate.incident_hash, candidate.signature, keys)))) incident = candidate;
        } catch { /* A malformed incident is unverified. */ }
        verified.set(id, incident);
        return incident;
      };
      return ledger.db.transaction(() => {
        const ids = ledger.db.prepare(`SELECT rowid, incident_id FROM incidents WHERE agent_id = ? AND created_ts >= ?
          AND created_ts < ? LIMIT ?`).all(scope.agentId, scope.since, scope.until, MAX_INCIDENTS + 1) as { rowid: number; incident_id: string }[];
        if (ids.length > MAX_INCIDENTS) throw new Error("Incident inventory limit exceeded");
        const preceding = ledger.db.prepare("SELECT incident_id FROM incidents WHERE agent_id = ? AND rowid < ? ORDER BY rowid DESC LIMIT 1");
        const transitionSize = ledger.db.prepare(`SELECT coalesce(sum(length(transition_id) + length(reason) + length(signature) + 1), 0) AS size
          FROM incident_transitions WHERE incident_id = ?`);
        return ids.sort((a, b) => a.rowid - b.rowid).flatMap(({ rowid, incident_id: id }) => {
          const incident = read(id);
          const priorId = (preceding.get(scope.agentId, rowid) as { incident_id: string } | undefined)?.incident_id;
          const previousHash = priorId === undefined ? "GENESIS_INCIDENT" : read(priorId)?.incident_hash;
          if (incident === null || incident.prev_incident_hash !== previousHash || !id || id.length > 1024
            || !incident.triggerId || incident.triggerId.length > 1024) {
            verified.set(id, null);
            gaps.push({ evidenceKind: "incident", id: id && id.length <= 1024 ? id : null, reason: "incident signature or preceding chain link did not verify" }); return [];
          }
          let { state, resolvedTs: resolvedAt } = incident;
          const size = (transitionSize.get(id) as { size: number }).size;
          if (size > MAX_INCIDENT_CHARS) {
            gaps.push({ evidenceKind: "incident", id, reason: "incident transitions exceeded report limits" });
            return [];
          }
          for (const change of size ? store.getIncidentTransitions(id) : []) {
            if (change.ts >= scope.until) break;
            if (change.fromState !== state || change.ts < incident.createdTs
              || !verifyHexDigestAny(incidentTransitionDigest(change), change.signature, keys)) {
              gaps.push({ evidenceKind: "incident", id, reason: "incident transition did not verify" });
              return [];
            }
            state = change.toState;
            if (state === "RESOLVED") resolvedAt = change.ts;
          }
          return [{ incidentId: id, triggerId: incident.triggerId, title: incident.title, state,
            severity: incident.severity, openedAt: incident.createdTs, resolvedAt }];
        }).sort((a, b) => b.openedAt - a.openedAt || a.incidentId.localeCompare(b.incidentId));
      })();
    } finally { ledger.close(); }
  } catch { gaps.push({ evidenceKind: "incident", id: null, reason: "incident inventory could not be read within report limits" }); return []; }
}
