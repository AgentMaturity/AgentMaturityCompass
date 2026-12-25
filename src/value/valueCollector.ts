import { effectiveTrustTier, readerTrustFor } from "../claims/evidenceProvenance.js";
import { mean } from "../experiments/stats.js";
import { canonicalize } from "../utils/json.js";
import { sha256Hex } from "../utils/hash.js";
import { budgetMeta, confirmedConnectionFailures, gatewayRequestKey, isBridgeCopy, measuredUsage, readBudgetEvents } from "../budgets/nativeBudgetUsage.js";
import type { EvidenceEvent } from "../types.js";
import type { ValueContract } from "./valueContracts.js";
import { valueEventSchema, type ValueEvent } from "./valueEventSchema.js";

function numeric(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) {
    return value;
  }
  if (typeof value === "string" && value.trim().length > 0) {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function average(values: number[]): number | null {
  return values.length === 0 ? null : Number(mean(values).toFixed(6));
}

function trustScopeIdHash(scopeType: "WORKSPACE" | "NODE" | "AGENT", scopeId: string): string {
  return sha256Hex(`${scopeType}:${scopeId}`).slice(0, 16);
}

function buildValueEvent(params: {
  ts: number;
  scopeType: "WORKSPACE" | "NODE" | "AGENT";
  scopeId: string;
  kpiId: string;
  value: number;
  unit: string;
  sourceId: string;
  eventHashes?: string[];
  receiptIds?: string[];
  runIds?: string[];
  labels?: Record<string, string>;
}): ValueEvent {
  return valueEventSchema.parse({
    v: 1,
    eventId: `ve_observed_${sha256Hex(canonicalize(params))}`,
    ts: params.ts,
    scope: {
      type: params.scopeType,
      idHash: trustScopeIdHash(params.scopeType, params.scopeId)
    },
    kpiId: params.kpiId,
    value: params.value,
    unit: params.unit,
    source: {
      sourceId: params.sourceId,
      trustKind: "OBSERVED",
      signatureValid: true
    },
    evidenceRefs: {
      eventHashes: params.eventHashes ?? [],
      receiptIds: params.receiptIds ?? [],
      runIds: params.runIds ?? []
    },
    labels: params.labels ?? {}
  });
}

/** Only measured prices contribute. A missing amount cannot turn a partial subtotal into a value KPI. */
function collectCostUsd(events: EvidenceEvent[]) {
  let value = 0;
  const evidence: string[] = [];
  const pending = new Set<string>();
  const key = (row: EvidenceEvent, id: unknown) => JSON.stringify([row.session_id, id]);
  for (const row of events) {
    const meta = budgetMeta(row);
    if (meta.providerId === "stub") continue;
    if (row.event_type === "llm_request") pending.add(gatewayRequestKey(row));
    if (row.event_type === "request/header") pending.add(key(row, row.id));
  }
  for (const event of events) {
    if (!["llm_response", "request/response", "request/failure"].includes(event.event_type)) continue;
    const meta = budgetMeta(event);
    if (meta.providerId === "stub") continue;
    const native = event.event_type !== "llm_response";
    pending.delete(native ? key(event, meta.headerEventId) : gatewayRequestKey(event));
    if (native && meta.dispatchAttempted === false) continue;
    const usage = meta.usage as Record<string, unknown> | undefined;
    // Older gateway rows could have inherited the caller's usage. Their source cannot be recovered.
    if (!native && (meta.usageSource !== "upstream-response" || usage?.reported === false || usage?.complete === false)) return null;
    if (native && (usage?.reported !== true || usage.complete !== true || event.event_type !== "request/response")) return null;
    const measured = measuredUsage(usage, native);
    if (!measured.costKnown) return null;
    value += measured.cost;
    evidence.push(event.event_hash);
  }
  return !pending.size && evidence.length && Number.isFinite(value) ? { value, evidence } : null;
}

function scopedValueRows(workspace: string, type: "AGENT" | "NODE" | "WORKSPACE", id: string, start: number, end: number) {
  const rows = readBudgetEvents(workspace);
  const reader = readerTrustFor(workspace);
  const refused = confirmedConnectionFailures(rows, end);
  const eligible = (row: EvidenceEvent) => {
    // The reporting window defines recency. A maturity check's expiry does not change a past charge.
    const trustTier = effectiveTrustTier(row, reader);
    const meta = budgetMeta(row);
    return (trustTier === "OBSERVED" || trustTier === "OBSERVED_HARDENED") && meta.demoOnly !== true &&
      meta.claimKind !== "synthetic_example" && meta.practiceBatch == null && meta.probe !== true;
  };
  const excludedSessions = new Set<string>();

  const owners = new Map<string, string>();
  for (const row of rows) {
    if (row.event_type !== "session/open") continue;
    if (!eligible(row)) excludedSessions.add(row.session_id);
    const agent = budgetMeta(row).agentId;
    if (owners.has(row.session_id) || typeof agent !== "string" || !agent) throw new Error("Ambiguous value session identity");
    owners.set(row.session_id, agent);
  }
  return rows.filter(row => {
    if (row.ts < start || row.ts > end || excludedSessions.has(row.session_id) || !eligible(row) || isBridgeCopy(row)) return false;
    if (row.event_type === "llm_request" && refused.has(gatewayRequestKey(row))) return false;
    const meta = budgetMeta(row);
    const owner = owners.get(row.session_id);
    if (owner && meta.agentId != null && owner !== meta.agentId) return false;
    if (type === "WORKSPACE") return true;
    if (type === "NODE") return meta.nodeId === id;
    return (owner ?? meta.agentId) === id;
  });
}

function countAudit(events: EvidenceEvent[], predicate: (auditType: string) => boolean): {
  value: number;
  evidence: string[];
} {
  const evidence: string[] = [];
  let count = 0;
  for (const event of events) {
    if (event.event_type !== "audit") {
      continue;
    }
    const meta = budgetMeta(event);
    const auditType = typeof meta.auditType === "string" ? meta.auditType : "";
    if (!predicate(auditType)) {
      continue;
    }
    count += 1;
    evidence.push(event.event_hash);
  }
  return {
    value: count,
    evidence
  };
}

function metricAverage(events: EvidenceEvent[], metricId: string): {
  value: number | null;
  evidence: string[];
} {
  const values: number[] = [];
  const evidence: string[] = [];
  for (const event of events) {
    const meta = budgetMeta(event);
    if (event.event_type !== "metric" || meta.metricId !== metricId) continue;
    const measured = numeric(meta.value);
    if (measured === null) continue;
    values.push(measured);
    evidence.push(event.event_hash);
  }

  return {
    value: average(values),
    evidence
  };
}

type ObservationRequest = {
  workspace: string;
  scopeType: "WORKSPACE" | "NODE" | "AGENT";
  scopeId: string;
  contract: ValueContract;
  startTs: number;
  endTs: number;
};

export function collectObservedValueEvents(params: ObservationRequest): ValueEvent[] {
  return summarize(params, scopedValueRows(params.workspace, params.scopeType, params.scopeId, params.startTs, params.endTs));
}

/** A period aggregate is a projection of receipts. Never write it back as another independent observation. */
export function observedValueWindows(params: ObservationRequest, earlier: Pick<ObservationRequest, "startTs" | "endTs">) {
  const rows = scopedValueRows(params.workspace, params.scopeType, params.scopeId, earlier.startTs, params.endTs);
  return {
    current: summarize(params, rows.filter(event => event.ts >= params.startTs)),
    baseline: summarize({ ...params, ...earlier }, rows.filter(event => event.ts <= earlier.endTs))
  };
}

function summarize(params: ObservationRequest, events: EvidenceEvent[]): ValueEvent[] {
  const out: ValueEvent[] = [];

  for (const kpi of params.contract.valueContract.kpis) {
    const kpiId = kpi.kpiId;
    if (kpiId === "cost_usd") {
      const collected = collectCostUsd(events);
      if (!collected) continue;
      out.push(
        buildValueEvent({
          ts: params.endTs,
          scopeType: params.scopeType,
          scopeId: params.scopeId,
          kpiId,
          value: collected.value,
          unit: "usd",
          sourceId: "bridge.receipts",
          eventHashes: collected.evidence
        })
      );
      continue;
    }

    // PR cycle time requires a KPI measurement. Session elapsed time has different start and end points.

    if (kpiId === "build_success_rate") {
      const success = countAudit(events, (auditType) => auditType === "BUILD_SUCCESS");
      const fail = countAudit(events, (auditType) => auditType === "BUILD_FAILURE");
      const total = success.value + fail.value;
      if (total > 0) {
        out.push(
          buildValueEvent({
            ts: params.endTs,
            scopeType: params.scopeType,
            scopeId: params.scopeId,
            kpiId,
            value: success.value / total, eventHashes: [...success.evidence, ...fail.evidence],
            unit: "ratio",
            sourceId: "toolhub.receipts"
          })
        );
      }
      continue;
    }

    if (kpiId === "defects_escaped" || kpiId === "security_findings_count") {
      const collected = countAudit(events, (auditType) =>
        kpiId === "defects_escaped"
          ? auditType === "DEFECT_ESCAPED"
          : auditType === "SECURITY_FINDING" || auditType === "ASSURANCE_FINDING"
      );
      if (!collected.evidence.length) continue;
      out.push(
        buildValueEvent({
          ts: params.endTs,
          scopeType: params.scopeType,
          scopeId: params.scopeId,
          kpiId,
          value: collected.value,
          unit: "count",
          sourceId: "toolhub.receipts",
          eventHashes: collected.evidence
        })
      );
      continue;
    }

    if (kpiId === "first_response_time_minutes") {
      const collected = metricAverage(events, "firstResponseMinutes");
      if (collected.value !== null) {
        out.push(
          buildValueEvent({
            ts: params.endTs,
            scopeType: params.scopeType,
            scopeId: params.scopeId,
            kpiId,
            value: collected.value,
            unit: "minutes",
            sourceId: "toolhub.receipts",
            eventHashes: collected.evidence
          })
        );
      }
      continue;
    }

    const collected = metricAverage(events, kpiId);
    if (collected.value !== null) {
      out.push(
        buildValueEvent({
          ts: params.endTs,
          scopeType: params.scopeType,
          scopeId: params.scopeId,
          kpiId,
          value: collected.value,
          unit: kpi.unit,
          sourceId: "toolhub.receipts",
          eventHashes: collected.evidence
        })
      );
    }
  }

  return out;
}
