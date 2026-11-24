import { relative } from "node:path";
import { countedApprovalDecisions, approvalRequestBindingDigest, verifyArtifactBytes } from "../approvals/approvalChainStore.js";
import { approvalDecisionSchema, approvalRequestSchema, type ApprovalDecisionRecord, type ApprovalRequestRecord } from "../approvals/approvalSchemas.js";
import { evaluateApprovalQuorum } from "../approvals/approvalQuorum.js";
import { getAgentPaths } from "../fleet/paths.js";
import { computeIncidentHash, createIncidentStore, verifyIncidentSignature } from "../incidents/incidentStore.js";
import { legacyLedgerRowKeys } from "../keys/operationalLedgerReader.js";
import { openLedger } from "../ledger/ledger.js";
import { hasTable } from "../ledger/ledgerSchema.js";
import { containedSize, listContainedDir, readContained } from "../utils/containedFs.js";
import { inMonitoringPeriod, type MonitoringGap, type MonitoringScope } from "./monitoringEvidence.js";

const MAX_APPROVAL_FILES = 20_000;
const MAX_APPROVAL_BYTES = 128 * 1024;
const MAX_INCIDENTS = 10_000;
const MAX_INCIDENT_STORE_BYTES = 256 * 1024 * 1024;

type Activity = { approvalId: string; ts: number; kind: "requested" | "granted" | "refused" | "expired" };

function readApprovalFiles<Row>(input: { scope: MonitoringScope; dir: string; parse: (data: unknown) => Row;
  idOf: (row: Row) => string; agentOf: (row: Row) => string; gaps: MonitoringGap[] }): Row[] {
  const { scope, dir, gaps } = input;
  try {
    const names = listContainedDir(scope.workspace, dir, MAX_APPROVAL_FILES).sort();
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

function approvalTimeline(request: ApprovalRequestRecord, decisions: ApprovalDecisionRecord[], now: number, complete: boolean): Activity[] {
  const approvalId = request.approvalRequestId;
  const records: Activity[] = [{ approvalId, ts: request.createdTs, kind: "requested" }];
  const selected: ApprovalDecisionRecord[] = [];
  for (const row of countedApprovalDecisions(decisions).sort((a, b) => a.decisionTs - b.decisionTs)) {
    if (row.decisionTs < request.createdTs || row.decisionTs > request.expiresTs || row.decisionTs > now) continue;
    selected.push(row);
    const { status } = evaluateApprovalQuorum({ request: { ...request, status: "PENDING" }, decisions: selected, now: row.decisionTs });
    if (status === "DENIED" || status === "QUORUM_MET") {
      records.push({ approvalId, ts: row.decisionTs, kind: status === "DENIED" ? "refused" : "granted" });
      return records;
    }
  }
  if (request.expiresTs < now && (request.status === "EXPIRED" || (complete && request.status === "PENDING"))) {
    records.push({ approvalId, ts: request.expiresTs + 1, kind: "expired" });
  }
  return records;
}

export function monitoringApprovals(scope: MonitoringScope, gaps: MonitoringGap[], now: number): Activity[] {
  const earlierGaps = gaps.length;
  const base = relative(scope.workspace, getAgentPaths(scope.workspace, scope.agentId).rootDir).split("\\").join("/");
  const requests = readApprovalFiles({ scope, dir: `${base}/approvals/requests`, parse: data => approvalRequestSchema.parse(data),
    idOf: row => row.approvalRequestId, agentOf: row => row.agentId, gaps });
  const decisions = readApprovalFiles({ scope, dir: `${base}/approvals/decisions`, parse: data => approvalDecisionSchema.parse(data),
    idOf: row => row.approvalDecisionId, agentOf: row => row.agentId, gaps });
  const requestsById = new Map(requests.map(request => [request.approvalRequestId, request]));
  const decisionsById = new Map<string, ApprovalDecisionRecord[]>();
  for (const decision of decisions) {
    const request = requestsById.get(decision.approvalRequestId);
    if (request === undefined || (decision.requestDigestSha256 !== undefined && decision.requestDigestSha256 !== approvalRequestBindingDigest(request))) {
      gaps.push({ evidenceKind: "approval", id: decision.approvalDecisionId, reason: "approval decision does not bind a verified request" });
      continue;
    }
    const prior = decisionsById.get(decision.approvalRequestId);
    if (prior) prior.push(decision);
    else decisionsById.set(decision.approvalRequestId, [decision]);
  }
  return requests.flatMap(request => approvalTimeline(request, decisionsById.get(request.approvalRequestId) ?? [], now, gaps.length === earlierGaps))
    .filter(row => inMonitoringPeriod(scope, row.ts));
}

export function monitoringIncidents(scope: MonitoringScope, gaps: MonitoringGap[]) {
  try {
    const paths = [".amc/evidence.sqlite", ".amc/evidence.sqlite-wal", ".amc/evidence.sqlite-shm"];
    const sizes = paths.map(path => containedSize(scope.workspace, path));
    if (sizes[0] === null) return [];
    if (sizes.some(size => (size ?? 0) > MAX_INCIDENT_STORE_BYTES)) throw new Error("Incident store size limit exceeded");
    const ledger = openLedger(scope.workspace, { readonly: true });
    try {
      if (!hasTable(ledger.db, "incidents")) return [];
      const incidents = createIncidentStore(ledger.db).getIncidentsByAgent(scope.agentId, undefined, MAX_INCIDENTS + 1, [scope.since, scope.until - 1]);
      if (incidents.length > MAX_INCIDENTS) throw new Error("Incident inventory limit exceeded");
      const keys = legacyLedgerRowKeys(scope.workspace);
      return incidents.flatMap(incident => {
        if (computeIncidentHash(incident) !== incident.incident_hash || !verifyIncidentSignature(scope.workspace, incident, keys)) {
          gaps.push({ evidenceKind: "incident", id: incident.incidentId, reason: "incident record did not verify" }); return [];
        }
        return [{ incidentId: incident.incidentId, triggerId: incident.triggerId, title: incident.title, state: incident.state,
          severity: incident.severity, openedAt: incident.createdTs, resolvedAt: incident.resolvedTs }];
      });
    } finally { ledger.close(); }
  } catch { gaps.push({ evidenceKind: "incident", id: null, reason: "incident inventory could not be read within report limits" }); return []; }
}
