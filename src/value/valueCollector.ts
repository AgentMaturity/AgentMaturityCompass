import { mean } from "../experiments/stats.js";
import { canonicalize } from "../utils/json.js";
import { sha256Hex } from "../utils/hash.js";
import { budgetMeta, measuredUsage, readBudgetEvents } from "../budgets/nativeBudgetUsage.js";
import type { EvidenceEvent } from "../types.js";
import type { ValueContract } from "./valueContracts.js";
import { valueEventSchema, type ValueEvent } from "./valueEventSchema.js";

function parseMeta(metaJson: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(metaJson) as unknown;
    if (parsed && typeof parsed === "object") {
      return parsed as Record<string, unknown>;
    }
    return {};
  } catch {
    return {};
  }
}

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
  for (const event of events) {
    if (!["llm_response", "request/response", "request/failure"].includes(event.event_type)) continue;
    const meta = budgetMeta(event);
    if (meta.providerId === "stub") continue;
    const native = event.event_type !== "llm_response";
    if (native && meta.dispatchAttempted === false) continue;
    const usage = meta.usage as Record<string, unknown> | undefined;
    if (native && (usage?.reported !== true || usage.complete !== true || event.event_type !== "request/response")) return null;
    const measured = measuredUsage(usage, native);
    if (!measured.costKnown) return null;
    value += measured.cost;
    evidence.push(event.event_hash);
  }
  return evidence.length && Number.isFinite(value) ? { value, evidence } : null;
}

/** Use only completed, signed session boundaries. An open session has no elapsed completion time. */
function collectSessionCycleHours(events: EvidenceEvent[]) {
  const opens = new Map<string, EvidenceEvent>(), durations: number[] = [], runIds: string[] = [], hashes: string[] = [];
  for (const event of events) {
    if (event.event_type === "session/open") opens.set(event.session_id, event);
    if (event.event_type !== "session/close") continue;
    const start = opens.get(event.session_id);
    if (!start || start.ts > event.ts) continue;
    durations.push((event.ts - start.ts) / 3600000);
    runIds.push(event.session_id);
    hashes.push(start.event_hash, event.event_hash);
    opens.delete(event.session_id);
  }
  return { value: average(durations), runIds, hashes };
}

function scopedValueRows(workspace: string, type: "AGENT" | "NODE" | "WORKSPACE", id: string, start: number, end: number) {
  const rows = readBudgetEvents(workspace);
  const owners = new Map<string, string>();
  for (const row of rows) {
    if (row.event_type !== "session/open") continue;
    const agent = budgetMeta(row).agentId;
    if (owners.has(row.session_id) || typeof agent !== "string" || !agent) throw new Error("Ambiguous value session identity");
    owners.set(row.session_id, agent);
  }
  return rows.filter(row => {
    if (row.ts < start || row.ts > end) return false;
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
    const meta = parseMeta(event.meta_json);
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
    const meta = parseMeta(event.meta_json);
    if (event.event_type === "metric") {
      const eventMetricId = typeof meta.metricId === "string" ? meta.metricId : "";
      if (eventMetricId !== metricId) {
        continue;
      }
      const measured = numeric(meta.value);
      if (measured !== null) {
        values.push(measured);
      }
      evidence.push(event.event_hash);
      continue;
    }
    const candidate = numeric(meta[metricId]);
    if (candidate !== null) {
      values.push(candidate);
      evidence.push(event.event_hash);
    }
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

    if (kpiId === "cycle_time_hours") {
      const collected = collectSessionCycleHours(events);
      if (collected.value !== null) {
        out.push(
          buildValueEvent({
            ts: params.endTs,
            scopeType: params.scopeType,
            scopeId: params.scopeId,
            kpiId,
            value: collected.value,
            unit: "hours",
            sourceId: "bridge.receipts",
            eventHashes: collected.hashes, runIds: collected.runIds
          })
        );
      }
      continue;
    }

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
          ? auditType.includes("DEFECT")
          : auditType.includes("SECURITY") || auditType.includes("ASSURANCE_FINDING")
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
