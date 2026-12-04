import { receiptWindowSelect } from "./projectTraceIndex.js";
import { z } from "zod";
import { openLedger } from "../ledger/ledger.js";
import type { EvidenceEvent } from "../types.js";
import { ensureContainedDir, listContainedDir, readContained, writeContained } from "../utils/containedFs.js";
import { sha256Hex } from "../utils/hash.js";
import { canonicalize, parseCanonicalJson } from "../utils/json.js";
import { workspaceIdFromDirectory } from "../workspaces/workspaceId.js";
import { projectionFilters, projectPrefix, readProjectedSpanRow, withProjectionRead, TRACE_PROJECTION_POLICY_SHA256,
  type ProjectedSpan, type ProjectionScope } from "../watch/traceProjection.js";

const digest = z.string().regex(/^[0-9a-f]{64}$/);
const label = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9 _-]{0,63}$/);
export const metricScope = projectionFilters.pick({ agentId: true, projectId: true }).strict();
export const metricDefinition = metricScope.extend({
  schema: z.literal("amc.project-trace-metric/v1"), name: label,
  operation: z.enum(["count", "error_rate", "mean_duration_ms"]), groupBy: z.enum(["none", "kind", "status"]),
  traffic: z.enum(["synthetic_example", "unclassified", "all"]), kind: projectionFilters.shape.kind,
  windowMs: z.number().int().min(1).max(7 * 86_400_000), minimum: z.number().int().min(1).max(256),
}).strict();
export type MetricDefinition = z.infer<typeof metricDefinition>;
export const monitorDefinition = metricScope.extend({
  schema: z.literal("amc.project-trace-monitor/v1"), name: label, metricId: digest,
  direction: z.enum(["above", "below"]), threshold: z.number().finite(), owner: label,
  delayMs: z.number().int().min(0).max(7 * 86_400_000),
  breachWindows: z.number().int().min(1).max(20), recoveryWindows: z.number().int().min(1).max(20),
}).strict();
export type MonitorDefinition = z.infer<typeof monitorDefinition>;

export function projectMetricDirectory(workspace: string, scope: ProjectionScope): string {
  return ".amc/project-trace-metrics/" + sha256Hex(canonicalize([workspaceIdFromDirectory(workspace), scope.agentId, scope.projectId]));
}
function define(workspace: string, type: "metrics" | "monitors", definition: MetricDefinition | MonitorDefinition): string {
  const bytes = canonicalize({ workspaceId: workspaceIdFromDirectory(workspace), fieldPolicy: TRACE_PROJECTION_POLICY_SHA256, definition });
  const id = sha256Hex(bytes);
  const folder = projectMetricDirectory(workspace, definition) + "/" + type;
  ensureContainedDir(workspace, folder);
  writeContained(workspace, folder + "/" + id + ".json", bytes, 0o600);
  return id;
}
function load<T extends MetricDefinition | MonitorDefinition>(workspace: string, type: "metrics" | "monitors", scope: ProjectionScope, id: string, schema: z.ZodType<T>): T {
  digest.parse(id);
  const bytes = readContained(workspace, projectMetricDirectory(workspace, scope) + "/" + type + "/" + id + ".json", 16_384);
  const raw = z.object({ workspaceId: z.string(), fieldPolicy: digest, definition: schema }).strict().parse(parseCanonicalJson(bytes));
  if (sha256Hex(bytes) !== id || raw.fieldPolicy !== TRACE_PROJECTION_POLICY_SHA256 || workspaceIdFromDirectory(workspace) !== raw.workspaceId
      || raw.definition.agentId !== scope.agentId || raw.definition.projectId !== scope.projectId) throw new Error("Metric or monitor revision mismatch.");
  return raw.definition;
}
export function saveProjectMetric(workspace: string, definition: MetricDefinition): string {
  return define(workspace, "metrics", metricDefinition.parse(definition));
}
export function loadProjectMetric(workspace: string, scope: ProjectionScope, revision: string): MetricDefinition {
  return load(workspace, "metrics", scope, revision, metricDefinition);
}
export function saveProjectMonitor(workspace: string, definition: MonitorDefinition): string {
  const spec = monitorDefinition.parse(definition);
  loadProjectMetric(workspace, spec, spec.metricId);
  return define(workspace, "monitors", spec);
}
export function loadProjectMonitor(workspace: string, scope: ProjectionScope, revision: string): MonitorDefinition {
  return load(workspace, "monitors", scope, revision, monitorDefinition);
}
export function listProjectMetricRevisions(workspace: string, scope: ProjectionScope, type: "metrics" | "monitors", page?: {after?:string;limit:number}) {
  return listContainedDir(workspace, projectMetricDirectory(workspace, scope) + "/" + type)
    .filter(f => /^[0-9a-f]{64}\.json$/.test(f) && (!page?.after || f.slice(0,-5) > page.after)).sort().slice(0,page?.limit).map(file => {
      const id = file.slice(0, -5);
      const name = type === "metrics" ? loadProjectMetric(workspace, scope, id).name : loadProjectMonitor(workspace, scope, id).name;
      return { id, name };
    });
}
type SampleStatus = "measured" | "empty" | "insufficient" | "incomplete";
export interface MetricCell {
  group: string; status: SampleStatus; value: number | null; spanCount: number; measured: number; unknown: number;
}
function cell(def: MetricDefinition, group: string, spans: ProjectedSpan[], incomplete: boolean): MetricCell {
  const values = spans.map(span => {
    if (def.operation === "count") return 1;
    if (def.operation === "error_rate") return span.status === "unset" ? null : Number(span.status === "error");
    return span.observedMs !== null && span.endMs !== null && span.endMs >= span.observedMs ? span.endMs - span.observedMs : null;
  }).filter((v): v is number => v !== null);
  const status: SampleStatus = incomplete ? "incomplete" : !spans.length ? "empty" : values.length < def.minimum ? "insufficient" : "measured";
  const sum = values.reduce((a, b) => a + b, 0);
  return { group, status, value: status === "measured" ? (def.operation === "count" ? sum : sum / values.length) : null,
    spanCount: spans.length, measured: values.length, unknown: spans.length - values.length };
}

function issues(workspaceId: string, scope: ProjectionScope, rows: ProjectedSpan[]) {
  const byFingerprint = new Map<string, ProjectedSpan[]>();
  for (const span of rows) {
    if (span.status !== "error") continue;
    const fields = span.errorCause
      ? ["amc.trace-issue/v2", workspaceId, scope.projectId, scope.agentId, span.kind, "error", span.errorCause.policySha256, span.errorCause.category]
      : ["amc.trace-issue/v1", workspaceId, scope.projectId, scope.agentId, span.kind, "error"];
    const fingerprint = sha256Hex(canonicalize(fields));
    const bucket = byFingerprint.get(fingerprint) ?? [];
    bucket.push(span);
    byFingerprint.set(fingerprint, bucket);
  }
  return [...byFingerprint.entries()].map(([fingerprint, bucket]) => ({
    fingerprint, ...(bucket[0]!.errorCause ? { errorCause: bucket[0]!.errorCause } : {}),
    kind: bucket[0]!.kind, status: "error" as const, count: bucket.length,
    traceCount: new Set(bucket.map(s => canonicalize([s.leaseId, s.traceId]))).size,
    lastReceivedMs: Math.max(...bucket.map(s => s.receivedMs)),
    examples: bucket.slice(-5).reverse().map(s => ({eventId: s.eventId, leaseId: s.leaseId, traceId: s.traceId, spanId: s.spanId})),
  })).sort((a, b) => b.count - a.count || b.lastReceivedMs - a.lastReceivedMs || a.fingerprint.localeCompare(b.fingerprint));
}

/** A bounded project window is fully scanned in one DB snapshot. Any unavailable candidate suppresses every metric. */
export function sampleProjectMetric(workspace: string, def: MetricDefinition, endMs: number, budget?: { maxReceipts: number; maxLedgerRows: number }) {
  const d = metricDefinition.parse(def);
  if (!Number.isSafeInteger(endMs) || endMs < d.windowMs) throw new Error("Invalid metric window end.");
  const maxReceipts = budget ? z.number().int().min(1).max(4096).parse(budget.maxReceipts) : 256;
  const maxLedgerRows = budget ? z.number().int().min(1).max(16384).parse(budget.maxLedgerRows) : undefined;
  const startMs = endMs - d.windowMs;
  const workspaceId = workspaceIdFromDirectory(workspace);
  const prefix = projectPrefix(workspaceId, d);
  const ledger = openLedger(workspace, {readonly: true});
  try {
    return withProjectionRead(ledger, () => {
      if (maxLedgerRows !== undefined && ledger.db.prepare("SELECT 1 FROM evidence_events LIMIT 1 OFFSET ?").get(maxLedgerRows)) {
        throw new Error("Workspace exceeds the ledger verification budget.");
      }
      const events = ledger.db.prepare(receiptWindowSelect)
        .all(prefix, prefix + "*", startMs, endMs, maxReceipts + 1) as Array<EvidenceEvent & { row_id: number }>;
      if (events.length > maxReceipts) throw new Error(`Window exceeds ${maxReceipts} candidate receipts. Shorten the window before evaluating it.`);
      const buckets = new Map<string, ProjectedSpan[]>();
      const evidence: Array<{ eventId: string; eventHash: string; payloadSha256: string }> = [];
      let unavailable = 0;
      let excluded = 0;
      for (const row of events) {
        const s = readProjectedSpanRow(ledger, d, row);
        if (!s) { unavailable++; continue; }
        const key = canonicalize([s.leaseId, s.traceId, s.spanId]);
        const versions = buckets.get(key) ?? [];
        versions.push(s);
        buckets.set(key, versions);
      }
      const usable: ProjectedSpan[] = [];
      let conflicts = 0;
      for (const versions of buckets.values()) {
        const eligible = versions.filter(s => (!d.kind || d.kind === s.kind) && (d.traffic === "all" || d.traffic === s.trafficClass));
        excluded += versions.length - eligible.length;
        if (!eligible.length) continue;
        // A revision that changed an included span's kind cannot silently drop out before conflict detection.
        for (const s of eligible) evidence.push({eventId:s.eventId,eventHash:s.eventHash,payloadSha256:s.payloadSha256});
        if (versions.length === 1) usable.push(versions[0]!);
        else conflicts++;
      }
      const byGroup = new Map<string, ProjectedSpan[]>();
      if (d.groupBy !== "none") for (const s of usable) {
        const group = s[d.groupBy];
        const list = byGroup.get(group) ?? [];
        list.push(s);
        byGroup.set(group, list);
      }
      const incomplete = conflicts > 0 || unavailable > 0;
      const groups = [...byGroup.entries()].sort(([a],[b]) => a.localeCompare(b)).map(([g, spans]) => cell(d, g, spans, incomplete));
      return { startMs, endMs, clock: "receipt" as const, definition: d,
        unit: d.operation === "count" ? "spans" : d.operation === "error_rate" ? "fraction" : "milliseconds",
        candidates: events.length, unavailable, conflicts, excluded, overall: cell(d, "all", usable, incomplete), groups, evidence,
        evidenceSha256: sha256Hex(canonicalize(evidence)), issues: issues(workspaceId, d, usable) };
    });
  } finally { ledger.close(); }
}
export type ProjectMetricSample = ReturnType<typeof sampleProjectMetric>;
