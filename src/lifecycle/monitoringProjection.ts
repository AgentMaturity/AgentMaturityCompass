import { projectNativeRunDiagnostics } from "../agent/nativeFailureGuidance.js";
import type { EvidenceEvent } from "../types.js";
import { inMonitoringPeriod, monitoringMeta, type MonitoringGap, type MonitoringScope, type readMonitoringEvidence } from "./monitoringEvidence.js";
import { LIFECYCLE_AUDIT } from "./governanceLifecycle.js";
import { UPDATE_POLICY_DECISION_AUDIT, updatePolicyRowsOf } from "./updatePolicyEvidence.js";
import { agentVersionManifestSchema, manifestDigest } from "./versionManifest.js";
import { CANARY_CHANGE_AUDIT, canaryChangeOf } from "./canaryPlan.js";
import { driftReportSummaryOf, TRAFFIC_DRIFT_AUDIT } from "./trafficDriftRecord.js";

const TOOLHUB_DENIALS = new Set(["TOOLHUB_BYPASS_ATTEMPTED", "TOOLHUB_GOVERNED_CALL_DENIED", "EXECUTE_FROZEN_ACTIVE", "BUDGET_EXCEEDED",
  "EXEC_TICKET_MISSING", "EXEC_TICKET_INVALID", "MANAGED_APPROVAL_REQUIRED", "AGENT_RULES_APPROVAL_REQUIRED", "AGENT_NOT_ACTIVE", "ACTION_DISPATCH_DENIED", "APPROVAL_REPLAY_ATTEMPTED", "APPROVAL_QUORUM_FAILED"]);
type Audit = { row: EvidenceEvent; auditType: string; meta: Record<string, unknown> };
type Version = { versionDigest: string; sessions: number; approvals: { approvalId: string; approvedAt: number }[] };
type CheckedEvidence = Awaited<ReturnType<typeof readMonitoringEvidence>>;
type Attempt = { trialId: string; versionDigest: string | null };

const text = (value: unknown): string | null => typeof value === "string" && value.length <= 1024 && value.length > 0 ? value : null;
const integer = (value: unknown): number | null => typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;
const digest = (value: unknown): string | null => typeof value === "string" && /^[a-f0-9]{64}$/.test(value) ? value : null;
const byTime = <T extends { ts: number }>(a: T, b: T): number => a.ts - b.ts;

function auditsFor(scope: MonitoringScope, rows: readonly EvidenceEvent[]): Audit[] {
  return rows.flatMap(row => {
    if (row.event_type !== "audit") return [];
    const meta = monitoringMeta(row), auditType = text(meta.auditType);
    const workspaceKill = meta.agentId === "workspace" && (auditType === "KILL_SWITCH_ACTIVATED" || auditType === "KILL_SWITCH_RELEASED");
    return auditType !== null && (meta.agentId === scope.agentId || workspaceKill) ? [{ row, auditType, meta }] : [];
  });
}

function lifecycleApprovals(scope: MonitoringScope, audits: readonly Audit[], versionFor: (digest: string) => Version) {
  for (const { row, meta, auditType } of audits) {
    if (row.ts >= scope.until || auditType !== LIFECYCLE_AUDIT.transition || (meta.to !== "approved" && meta.to !== "active")) continue;
    const manifest = agentVersionManifestSchema.safeParse(meta.manifest), approvalId = text(meta.approvalId);
    if (!manifest.success || manifest.data.agentId !== scope.agentId || approvalId === null) continue;
    const current = manifestDigest(manifest.data);
    if (current === meta.manifestDigest) versionFor(current).approvals.push({ approvalId, approvedAt: row.ts });
  }
}

function addSuiteAttempt(attempts: Map<string, Attempt[]>, open: EvidenceEvent, versionDigest: string | null): boolean {
  const stamp = monitoringMeta(open).caseExecution as Record<string, unknown> | null | undefined;
  const trialId = text(stamp?.trialId), casebook = text(stamp?.casebookId), suiteHash = digest(stamp?.caseSha256);
  const match = trialId?.match(/^([a-f0-9]{16}):([^:]+):([1-9][0-9]*)$/);
  if (!match || !casebook?.startsWith("eval-suite:") || !suiteHash || stamp?.v !== 1 || stamp.caseId !== match[2]) return false;
  const key = JSON.stringify([match[1], casebook.slice("eval-suite:".length), suiteHash]);
  const entries = attempts.get(key) ?? [];
  entries.push({ trialId: trialId!, versionDigest });
  attempts.set(key, entries);
  return true;
}

/** The version a verified session ran in the period: its last admitted update decision before its first turn there. */
export function sessionStartVersion(scope: MonitoringScope, rows: readonly EvidenceEvent[]) {
  const firstTurn = rows.findIndex(row => row.event_type === "turn/start" && inMonitoringPeriod(scope, row.ts));
  const policies = firstTurn < 0 ? [] : updatePolicyRowsOf(rows.slice(0, firstTurn).filter(row => row.ts <= rows[firstTurn]!.ts
    && row.meta_json.includes(UPDATE_POLICY_DECISION_AUDIT))).filter(row => row.agentId === scope.agentId && row.decision !== "refuse");
  return { firstTurn, start: policies.at(-1) };
}

function projectVersions(scope: MonitoringScope, evidence: CheckedEvidence, audits: readonly Audit[]) {
  const suiteVersions = new Map<string, Set<string>>(), suiteAttempts = new Map<string, Attempt[]>();
  const versions = new Map<string, Version>();
  const versionFor = (value: string) => {
    const found = versions.get(value);
    if (found) return found;
    const entry: Version = { versionDigest: value, sessions: 0, approvals: [] };
    versions.set(value, entry);
    return entry;
  };
  lifecycleApprovals(scope, audits, versionFor);
  const sessions = evidence.verified.map(({ id, open, rows }) => {
    const { firstTurn, start } = sessionStartVersion(scope, rows);
    if (start?.versionDigest) {
      const version = versionFor(start.versionDigest);
      version.sessions++;
      if (start.approvedAt !== null && start.approvalId !== null && start.approvedAt <= start.ts && start.versionDigest === start.lastApprovedVersionDigest) {
        version.approvals.push({ approvalId: start.approvalId, approvedAt: start.approvedAt });
      }
      if (start.suiteResultSha256 !== null) {
        const held = suiteVersions.get(start.suiteResultSha256) ?? new Set<string>();
        held.add(start.versionDigest);
        suiteVersions.set(start.suiteResultSha256, held);
      }
    }
    const versionDigest = start?.versionDigest ?? null;
    const kind = addSuiteAttempt(suiteAttempts, open, versionDigest) ? "eval attempt" : "native";
    return { sessionId: id, startedAt: open.ts, ran: firstTurn >= 0, kind, versionDigest };
  }).sort((a, b) => a.startedAt - b.startedAt || a.sessionId.localeCompare(b.sessionId));
  return { sessions: { ran: sessions.filter(row => row.ran).length, verified: sessions.length, records: sessions }, suiteVersions, suiteAttempts, versions: [...versions.values()]
    .filter(version => version.sessions > 0).map(version => ({ ...version, approvals: [...new Map(version.approvals.sort((a, b) => a.approvedAt - b.approvedAt)
      .reverse().map(row => [row.approvalId, row])).values()].reverse() })).sort((a, b) => a.versionDigest.localeCompare(b.versionDigest)) };
}

function projectDenials(audits: readonly Audit[]) {
  const groups = new Map<string, { guard: string; actionClass: string; count: number }>();
  for (const { auditType, meta, row } of audits) {
    const updateRefusal = auditType === UPDATE_POLICY_DECISION_AUDIT && updatePolicyRowsOf([row])[0]?.decision === "refuse";
    if (auditType !== "TOOL_CALL_DENIED" && !updateRefusal && !(TOOLHUB_DENIALS.has(auditType) && typeof meta.intentId === "string")) continue;
    const guard = updateRefusal ? "agent-update-policy" : text(meta.denialGuard) ?? (auditType === "TOOL_CALL_DENIED" ? "unrecorded" : auditType);
    const actionClass = updateRefusal ? "session-start" : text(meta.actionClass) ?? "unrecorded";
    const key = JSON.stringify([guard, actionClass]);
    const previous = groups.get(key);
    groups.set(key, { guard, actionClass, count: (previous?.count ?? 0) + 1 });
  }
  return [...groups.values()].sort((a, b) => a.guard.localeCompare(b.guard) || a.actionClass.localeCompare(b.actionClass));
}

function projectKills(scope: MonitoringScope, audits: readonly Audit[]) {
  const releases = new Map<string, Audit[]>();
  for (const audit of audits) {
    const id = text(audit.meta.killId);
    if (audit.auditType !== "KILL_SWITCH_RELEASED" || id === null || audit.row.ts >= scope.until) continue;
    const prior = releases.get(id);
    if (prior) prior.push(audit);
    else releases.set(id, [audit]);
  }
  return audits.flatMap(({ row, auditType, meta }) => {
    if (auditType !== "KILL_SWITCH_ACTIVATED" || row.ts >= scope.until) return [];
    const killId = text(meta.killId), incidentId = text(meta.incidentId), mode = text(meta.mode);
    const target = meta.scope as { kind?: string; id?: string } | null | undefined;
    if (killId === null || mode === null || (target?.kind !== "workspace" && (target?.kind !== "agent" || target.id !== scope.agentId))) return [];
    const release = releases.get(killId)?.find(candidate => candidate.row.ts >= row.ts && (incidentId === null || candidate.meta.incidentId === incidentId));
    const releasedAt = release?.row.ts ?? null;
    if (!inMonitoringPeriod(scope, row.ts) && (releasedAt === null || !inMonitoringPeriod(scope, releasedAt))) return [];
    return [{ killId, incidentId, mode, scope: target.kind, activatedAt: row.ts, releasedAt, eventId: row.id, releaseEventId: release?.row.id ?? null }];
  });
}

function projectSuites(audits: readonly Audit[], versions: ReadonlyMap<string, ReadonlySet<string>>, trialRuns: ReadonlyMap<string, readonly Attempt[]>) {
  return audits.flatMap(({ row, auditType, meta }) => {
    if (auditType !== "EVAL_SUITE_RUN") return [];
    const suiteId = text(meta.suiteId), runId = text(meta.runId), resultsSha256 = digest(meta.resultsSha256);
    const attempts = integer(meta.attempts), passes = integer(meta.passes), errors = integer(meta.errors), suiteHash = digest(meta.suiteSha256);
    if (suiteId === null || runId === null || resultsSha256 === null || attempts === null || passes === null || errors === null || (passes + errors) > attempts) return [];
    const bindings = new Set(versions.get(resultsSha256));
    const trials = suiteHash === null ? [] : trialRuns.get(JSON.stringify([runId, suiteId, suiteHash])) ?? [];
    if (attempts > 0 && trials.length === attempts && new Set(trials.map(trial => trial.trialId)).size === attempts
      && trials.every(trial => trial.versionDigest !== null)) {
      for (const trial of trials) bindings.add(trial.versionDigest!);
    }
    const versionDigest = bindings.size === 1 ? [...bindings][0]! : null;
    return [{ suiteId, runId, eventId: row.id, ts: row.ts, resultsSha256, versionDigest, attempts, passes, errors, failures: attempts - passes - errors }];
  }).sort(byTime);
}

function projectBudgets(scope: MonitoringScope, audits: readonly Audit[], evidence: CheckedEvidence) {
  const auditRefusals = audits.filter(({ auditType, meta }) => auditType === "BUDGET_EXCEEDED"
    || (auditType === "TOOL_CALL_DENIED" && meta.denialGuard === "budgets"))
    .map(({ row, meta }) => ({ eventId: row.id, ts: row.ts, source: typeof meta.actionClass === "string" ? "tool" : "model" }));
  const nativeRefusals = evidence.verified.flatMap(({ id, rows }) => {
    const failures = new Set(projectNativeRunDiagnostics(rows, id).filter(row => row.guidance.code === "AMC_NATIVE_BUDGET_REFUSED").map(row => row.eventId));
    return rows.filter(row => failures.has(row.id) && inMonitoringPeriod(scope, row.ts)).map(row => ({ eventId: row.id, ts: row.ts, source: "model" }));
  });
  return [...auditRefusals, ...nativeRefusals].sort(byTime);
}

function driftOutcome(payloadBytes: Buffer | undefined): { outcome: string; currentRunId: string | null } | null {
  if (payloadBytes === undefined || payloadBytes.length > 16_384) return null;
  try {
    const payload = JSON.parse(payloadBytes.toString("utf8")) as Record<string, unknown>;
    const outcome = text(payload.outcome);
    return outcome !== null && ["not-evaluated", "unconfirmed", "no-rule-triggered"].includes(outcome)
      ? { outcome, currentRunId: text(payload.currentRunId) } : null;
  } catch { return null; }
}

function projectDrift(evidence: CheckedEvidence, audits: readonly Audit[], gaps: MonitoringGap[]) {
  return audits.flatMap(({ row, auditType, meta }) => {
    if (auditType !== "DRIFT_REGRESSION_DETECTED" && auditType !== "DRIFT_CHECK_RECORDED") return [];
    const checked = auditType === "DRIFT_REGRESSION_DETECTED" ? { outcome: "regression", currentRunId: text(meta.currentRunId) }
      : driftOutcome(evidence.driftPayloads.get(row.id));
    if (checked === null) { gaps.push({ evidenceKind: "drift", id: row.id, reason: "verified check has no readable outcome" }); return []; }
    return [{ eventId: row.id, ts: row.ts, ...checked, ruleId: text(meta.ruleId), incidentId: text(meta.incidentId) }];
  }).sort(byTime);
}

/** HP-42: canary plans, holds, promotions and rollbacks, and traffic drift reports, signed in the period. */
function projectCanary(audits: readonly Audit[]) {
  const changes = audits.flatMap(({ row, auditType, meta }) => {
    const change = auditType === CANARY_CHANGE_AUDIT ? canaryChangeOf(meta) : null;
    return change === null ? [] : [{ eventId: row.id, ts: row.ts, planId: change.plan.planId, change: change.change, status: change.status,
      automatic: change.automatic, candidateVersionDigest: change.plan.candidateVersionDigest, actor: change.actor, reason: change.reason }];
  }).sort(byTime);
  const driftReports = audits.flatMap(({ row, auditType, meta }) => {
    const report = auditType === TRAFFIC_DRIFT_AUDIT ? driftReportSummaryOf(meta) : null;
    return report === null ? [] : [{ eventId: row.id, ts: row.ts, ...report }];
  }).sort(byTime);
  return { changes, driftReports };
}

export function projectMonitoringEvidence(scope: MonitoringScope, evidence: CheckedEvidence, gaps: MonitoringGap[]) {
  const rows = [...evidence.operations, ...evidence.verified.flatMap(session => session.rows)];
  const allAudits = auditsFor(scope, rows);
  const audits = allAudits.filter(({ row }) => inMonitoringPeriod(scope, row.ts));
  const { suiteVersions, suiteAttempts, sessions, versions } = projectVersions(scope, evidence, allAudits);
  return { seenAt: [...audits.map(({ row }) => row.ts), ...evidence.verified.flatMap(session => session.rows
    .filter(row => inMonitoringPeriod(scope, row.ts)).map(row => row.ts))],
    sessions, versions, denials: projectDenials(audits), killSwitches: projectKills(scope, allAudits),
    suites: projectSuites(audits, suiteVersions, suiteAttempts), driftChecks: projectDrift(evidence, audits, gaps), budgetRefusals: projectBudgets(scope, audits, evidence),
    canary: projectCanary(audits) };
}
