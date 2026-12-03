/**
 * Cost Tracker — Gap 5
 *
 * Real cost tracking from actual observability data.
 * Not "do you track costs?" — actual dollars, per-run, per-model, per-agent.
 * Historical trends, anomaly detection, budget alerts.
 */

import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { withControlFileLock } from "../lifecycle/controlFileLock.js";
import { canonicalize } from "../utils/json.js";
import { readContainedOrNull } from "../utils/containedFs.js";
import { sha256Hex } from "../utils/hash.js";
import { ensureDir, pathExists, readUtf8, writeFileAtomic } from "../utils/fs.js";
import type { NormalizedTrace } from "../watch/observabilityBridge.js";
import { validateAgentId } from "../adapters/hookProviders/installFiles.js";
import { attributeEconomicNodes, normalizeSpanUsage } from "../watch/observabilityUsage.js";

/* ── Types ───────────────────────────────────────────────────────── */

export interface CostRecord {
  id: string;
  traceId: string;
  projectId?: string;
  sourceTraceKey?: string;
  sourceId?: string;
  billingVersion?: 2;
  aggregateParent?: boolean;
  parentSpanId?: string;
  costCovered?: boolean;
  tokensCovered?: boolean;
  costComplete?: boolean;
  componentsKnown?: boolean;
  spanId?: string;
  agentId: string;
  ts: number;
  model: string;
  provider: string;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  costUsd: number | null;
  costSource?: "reported" | "estimated" | "unknown";
  tokensKnown?: boolean;
  durationMs: number;
  status: "ok" | "error";
  sessionId?: string;
  tags?: string[];
}

export interface CostBucket {
  startTs: number;
  endTs: number;
  totalCostUsd: number;
  totalTokens: number;
  totalCalls: number;
  errorCount: number;
  byModel: Record<string, { costUsd: number; tokens: number; calls: number }>;
  byProvider: Record<string, { costUsd: number; tokens: number; calls: number }>;
}

export interface CostAnomaly {
  id: string;
  type: "spike" | "sustained_increase" | "budget_warning" | "budget_exceeded" | "unusual_model";
  severity: "info" | "warning" | "critical";
  message: string;
  details: Record<string, unknown>;
  ts: number;
}

export interface CostReport {
  /** totalCostUsd includes only known amounts; historical rows may lack their source classification. */
  unpricedCalls: number;
  callsWithUnknownTokens: number;
  costComplete: boolean;
  tokenUsageComplete: boolean;
  unresolvedHistoricalCalls: number;
  unresolvedHistoricalUsd: number;
  agentId: string;
  periodStart: number;
  periodEnd: number;
  totalCostUsd: number;
  totalTokens: number;
  totalCalls: number;
  errorCount: number;
  /** Null over a window with no calls: no error rate was measured. */
  errorRate: number | null;
  avgCostPerCall: number | null;
  avgTokensPerCall: number | null;
  avgCostPerDay: number | null;
  projectedMonthlyCostUsd: number | null;
  costByModel: Record<string, { costUsd: number; tokens: number; calls: number; avgCostPerCall: number | null; pctOfTotal: number }>;
  costByProvider: Record<string, { costUsd: number; tokens: number; calls: number }>;
  costByDay: CostBucket[];
  anomalies: CostAnomaly[];
  topExpensiveTraces: Array<{ traceId: string; projectId?: string; sessionId?: string; sourceTraceKey?: string; costUsd: number; model: string; tokens: number }>;
  recommendations: string[];
}

export interface CostTrackerConfig {
  workspace: string;
  agentId: string;
  budgetUsd?: number;
  budgetPeriod?: "daily" | "weekly" | "monthly";
  retentionDays?: number;
}

/* ── Cost Tracker ────────────────────────────────────────────────── */

function mergeCharge(old: CostRecord | undefined, row: CostRecord): CostRecord {
  if (!old) return row;
  const priceRank = (value: CostRecord) =>
    value.costUsd === null ? 0 : value.costSource === "reported" ? 3 : value.costSource === "estimated" ? 2 : 1;
  if (priceRank(old) === 3 && priceRank(row) === 3 && old.costUsd !== row.costUsd) {
    throw new Error("Conflicting reported charges for the same trace attempt.");
  }
  if (old.tokensKnown && row.tokensKnown && old.totalTokens !== row.totalTokens) {
    throw new Error("Conflicting reported tokens for the same trace attempt.");
  }
  const improvedAggregate =
    !row.spanId &&
    !old.costComplete &&
    row.costUsd !== null &&
    (row.costComplete === true || row.costUsd >= (old.costUsd ?? 0));
  const price = priceRank(row) > priceRank(old) || improvedAggregate ? row : old;
  const tokens = row.tokensKnown && (!old.tokensKnown || row.componentsKnown) ? row : old;
  return {
    ...old,
    billingVersion: row.billingVersion ?? old.billingVersion,
    parentSpanId: row.parentSpanId ?? old.parentSpanId,
    costUsd: price.costUsd,
    costSource: price.costSource,
    costComplete: price.costComplete,
    promptTokens: tokens.promptTokens,
    completionTokens: tokens.completionTokens,
    totalTokens: tokens.totalTokens,
    tokensKnown: tokens.tokensKnown,
    componentsKnown: tokens.componentsKnown,
    model: old.model === "unknown" ? row.model : old.model,
    provider: old.provider === "unknown" ? row.provider : old.provider,
    status: old.status === "error" || row.status === "error" ? "error" : "ok",
  };
}

export function billingTraceKey(
  agentId: string,
  trace: Pick<NormalizedTrace, "projectId" | "traceId" | "sessionId" | "sourceId">
): string {
  const parts = [agentId, trace.projectId ?? null, trace.traceId, trace.sessionId ?? null];
  if (trace.sourceId) parts.push(trace.sourceId);
  return sha256Hex(canonicalize(parts));
}

const priceMissing = (record: CostRecord) =>
  !record.aggregateParent && (record.costComplete === false || (record.costUsd === null && !record.costCovered));
const tokensMissing = (record: CostRecord) =>
  !record.aggregateParent &&
  !record.tokensCovered &&
  (record.tokensKnown === false || (record.tokensKnown === undefined && record.totalTokens === 0));

/** Preserve original historical rows on disk. Exclude possible overlaps from the primary subtotal and report them separately. */
function reconcileHistorical(rows: CostRecord[]) {
  const modern = rows.filter((row) => row.billingVersion === 2);
  const byAttempt = new Map<string, CostRecord[]>();
  const key = (row: CostRecord) =>
    canonicalize([row.agentId, row.traceId, row.sessionId ?? null, row.ts, row.durationMs]);
  for (const row of modern) {
    const id = key(row);
    const bucket = byAttempt.get(id) ?? [];
    bucket.push(row);
    byAttempt.set(id, bucket);
  }
  const historicCounts = new Map<string, number>();
  for (const row of rows)
    if (row.billingVersion !== 2) historicCounts.set(key(row), (historicCounts.get(key(row)) ?? 0) + 1);
  const accepted: CostRecord[] = [],
    unresolved: CostRecord[] = [];
  for (const row of rows) {
    if (row.billingVersion === 2) {
      accepted.push(row);
      continue;
    }
    const matches = (byAttempt.get(key(row)) ?? []).filter(
      (candidate) =>
        (!row.projectId || row.projectId === candidate.projectId) &&
        (!row.spanId || row.spanId === candidate.spanId) &&
        (row.model === "unknown" || candidate.model === "unknown" || row.model === candidate.model) &&
        (row.provider === "unknown" || candidate.provider === "unknown" || row.provider === candidate.provider)
    );
    if (!matches.length) {
      accepted.push(row);
      continue;
    }
    const match = matches[0]!;
    const equivalent =
      matches.length === 1 &&
      historicCounts.get(key(row)) === 1 &&
      row.projectId === match.projectId &&
      row.sourceId === match.sourceId &&
      row.costUsd === match.costUsd &&
      row.totalTokens === match.totalTokens;
    if (!equivalent) unresolved.push(row);
  }
  const aggregates = new Set(
    accepted.filter((row) => row.sourceTraceKey && !row.spanId).map((row) => row.sourceTraceKey)
  );
  if (!accepted.some((row) => row.parentSpanId || (row.spanId && aggregates.has(row.sourceTraceKey))))
    return { accepted, unresolved };
  const keyed = (row: CostRecord, spanId: string | null) => canonicalize([row.sourceTraceKey, spanId]);
  const scoped = accepted.filter((row) => row.sourceTraceKey);
  const present = new Set(scoped.map((row) => keyed(row, row.spanId ?? null)));
  const allocations = attributeEconomicNodes(
    scoped.map((row) => {
      const parent = row.parentSpanId ? keyed(row, row.parentSpanId) : undefined;
      const root = row.spanId && aggregates.has(row.sourceTraceKey) ? keyed(row, null) : undefined;
      return {
        id: keyed(row, row.spanId ?? null),
        parentId: parent && present.has(parent) ? parent : root,
        cost: row.costUsd !== null,
        tokens: row.tokensKnown === true || row.totalTokens > 0,
        call: true,
        costComplete: row.costComplete,
        tokensComplete: row.tokensKnown,
      };
    })
  );
  const attributed = accepted.flatMap((row) => {
    if (!row.sourceTraceKey) return [row];
    const allocation = allocations.get(keyed(row, row.spanId ?? null))!;
    if (!allocation.call && !allocation.cost && !allocation.tokens) return [];
    return [
      {
        ...row,
        aggregateParent: !allocation.call,
        costCovered: allocation.costCovered,
        tokensCovered: allocation.tokensCovered,
        costComplete: allocation.costCovered,
        costUsd: allocation.cost ? row.costUsd : null,
        totalTokens: allocation.tokens ? row.totalTokens : 0,
        promptTokens: allocation.tokens ? row.promptTokens : 0,
        completionTokens: allocation.tokens ? row.completionTokens : 0,
      },
    ];
  });
  return { accepted: attributed, unresolved };
}

function parseStoredCosts(text: string, agentId: string): CostRecord[] {
  const rows: unknown = JSON.parse(text);
  if (
    !Array.isArray(rows) ||
    rows.some(
      (r) =>
        !r ||
        typeof r.id !== "string" ||
        r.agentId !== agentId ||
        typeof r.traceId !== "string" ||
        typeof r.model !== "string" ||
        typeof r.provider !== "string" ||
        !Number.isFinite(r.ts) ||
        !Number.isFinite(r.totalTokens) ||
        (r.costUsd !== null && !Number.isFinite(r.costUsd))
    )
  )
    throw new Error("Stored cost records are invalid.");
  return rows as CostRecord[];
}

// The filter only withholds comparisons. Collisions can suppress an otherwise
// comparable family; they cannot admit a family whose missing row was recorded.
const familyFilterBytes = 8192;
type CostCoverage = {
  schema: "amc.watch.cost-coverage/v2";
  agentId: string;
  recordsSha256: string;
  retainedFromMs: number;
  evictedFamilies: string | null;
};
function familyBits(row: CostRecord) {
  const key = row.sourceTraceKey ?? billingTraceKey(row.agentId, row);
  const hash = Buffer.from(sha256Hex(key), "hex");
  return [0, 2, 4, 6].map(offset => hash.readUInt16BE(offset));
}
function readCostCoverage(workspace: string, agentId: string): CostCoverage | null {
  const raw = readContainedOrNull(workspace, `.amc/agents/${agentId}/costs/cost_coverage.json`, 16 * 1024);
  if (!raw) return null;
  try {
    const v = JSON.parse(raw.toString("utf8"));
    const bits = typeof v?.evictedFamilies === "string" ? Buffer.from(v.evictedFamilies, "base64") : null;
    const validFilter = v?.evictedFamilies === null || (bits?.length === familyFilterBytes && bits.toString("base64") === v.evictedFamilies);
    return v?.schema === "amc.watch.cost-coverage/v2" && v.agentId === agentId && validFilter &&
      typeof v.recordsSha256 === "string" && /^[a-f0-9]{64}$/.test(v.recordsSha256) &&
      Number.isSafeInteger(v.retainedFromMs) && v.retainedFromMs >= 0 ? v as CostCoverage : null;
  } catch { return null; }
}

/** Read the same local billing snapshot as Watch. Include whole trace families before
 * attribution so a parent and its itemized children can straddle a window boundary. */
export function readProjectCostWindow(workspace: string, scope: { agentId: string; projectId: string },
  start: number, end: number, limit: number) {
  const agent = validateAgentId(scope.agentId);
  const raw = readContainedOrNull(workspace, `.amc/agents/${agent}/costs/cost_records.json`, 32 * 1024 * 1024);
  const coverage = readCostCoverage(workspace, agent);
  const retainedFromMs = raw && coverage && coverage.recordsSha256 === sha256Hex(raw) ? coverage.retainedFromMs : null;
  const familyFilter = retainedFromMs !== null && coverage?.evictedFamilies ? Buffer.from(coverage.evictedFamilies, "base64") : null;
  const rows = raw ? parseStoredCosts(raw.toString("utf8"), agent) : [];
  if (rows.length > 50_000) return null;
  const inWindow = (r: CostRecord) => r.ts >= start && r.ts < end;
  const families = new Set(rows.filter(r => r.projectId === scope.projectId && inWindow(r) && r.sourceTraceKey)
    .map(r => r.sourceTraceKey));
  const scoped = rows.filter(r => r.projectId === scope.projectId && (inWindow(r) || families.has(r.sourceTraceKey)));
  const unscopedTimes = rows.filter(r => !r.projectId && inWindow(r)).map(r => r.ts);
  if (scoped.length + unscopedTimes.length > limit) return null;
  const ids = new Set(scoped.map(r => r.id));
  if (ids.size !== scoped.length) throw new Error("Duplicate record identifiers in project charge history.");
  const incompleteFamilyTimes = scoped.filter(row => inWindow(row) && (!familyFilter ||
    familyBits(row).every(bit => (familyFilter[bit >>> 3]! & (1 << (bit & 7))) !== 0))).map(row => row.ts);
  const { accepted, unresolved } = reconcileHistorical(scoped);
  return {
    incompleteFamilyTimes,
    retainedFromMs, examined: scoped.length + unscopedTimes.length, accepted: accepted.filter(inWindow), unresolved: unresolved.filter(inWindow), unscopedTimes,
  };
}

export class CostTracker {
  private config: Required<CostTrackerConfig>;
  private recordsById = new Map<string, CostRecord>();
  private pending = new Map<string, CostRecord>();
  private get records(): CostRecord[] {
    return reconcileHistorical([...this.recordsById.values()]).accepted;
  }
  private maxRecords = 50000;

  constructor(config: CostTrackerConfig) {
    this.config = {
      workspace: config.workspace,
      agentId: validateAgentId(config.agentId),
      budgetUsd: config.budgetUsd ?? Infinity,
      budgetPeriod: config.budgetPeriod ?? "monthly",
      retentionDays: config.retentionDays ?? 90,
    };
    this.loadFromDisk();
  }

  /** Record cost from a normalized trace */
  recordTrace(trace: NormalizedTrace): CostRecord[] {
    const newRecords: CostRecord[] = [];
    const scopeKey = billingTraceKey(this.config.agentId, trace);
    const spansById = new Map(trace.spans.map((span) => [span.spanId, span]));
    const economic = (span: NormalizedTrace["spans"][number]) =>
      span.kind === "llm_call" ||
      span.costUsd !== undefined ||
      span.tokenUsage !== undefined ||
      span.reportedTotalTokens !== undefined;
    const aggregateId = sha256Hex(canonicalize([scopeKey, "aggregate"]));
    let observedSpan = false;

    for (const span of trace.spans) {
      if (!economic(span)) continue;
      let parentId = span.parentSpanId;
      const visited = new Set([span.spanId]);
      while (parentId && !visited.has(parentId)) {
        const parent = spansById.get(parentId);
        if (!parent || economic(parent)) break;
        visited.add(parentId);
        parentId = parent.parentSpanId;
      }
      observedSpan = true;
      const usage = normalizeSpanUsage(
        span.model,
        span.tokenUsage?.prompt,
        span.tokenUsage?.completion,
        span.tokenUsage?.total ?? span.reportedTotalTokens,
        span.costUsd
      );
      const amount = span.costSource === "unknown" ? undefined : usage.costUsd;
      const basis = amount === undefined ? "unknown" : span.costSource ?? usage.costSource;

      const record: CostRecord = {
        id: sha256Hex(canonicalize([scopeKey, "span", span.spanId])),
        billingVersion: 2,
        projectId: trace.projectId,
        sourceId: trace.sourceId,
        sourceTraceKey: scopeKey,
        spanId: span.spanId,
        parentSpanId: parentId,
        componentsKnown: !!usage.tokenUsage,
        costComplete: amount !== undefined,
        traceId: trace.traceId,
        agentId: this.config.agentId,
        ts: span.endTimeMs,
        model: span.model ?? "unknown",
        provider: span.provider ?? "unknown",
        promptTokens: usage.tokenUsage?.prompt ?? 0,
        completionTokens: usage.tokenUsage?.completion ?? 0,
        totalTokens: usage.tokenUsage?.total ?? usage.reportedTotalTokens ?? 0,
        tokensKnown: usage.tokenUsage !== undefined || usage.reportedTotalTokens !== undefined,
        costUsd: amount ?? null,
        costSource: basis,
        durationMs: span.durationMs,
        status: span.status === "error" ? "error" : "ok",
        sessionId: trace.sessionId,
      };

      newRecords.push(record);
    }

    // Keep an independent trace-level signal if its span-level breakdown is absent.
    const traceHasUsage =
      trace.llmCallCount > 0 || trace.totalCostUsd > 0 || trace.costUsageComplete === true || trace.totalTokens > 0;
    const missingSpanCost =
      trace.costUsageComplete !== undefined &&
      (trace.totalCostUsd > 0 || trace.costUsageComplete) &&
      !newRecords.some((row) => row.costUsd !== null);
    const missingSpanTokens =
      trace.tokenUsageComplete !== undefined &&
      (trace.totalTokens > 0 || trace.tokenUsageComplete) &&
      !newRecords.some((row) => row.tokensKnown);
    if ((!observedSpan && traceHasUsage) || missingSpanCost || missingSpanTokens) {
      const record: CostRecord = {
        id: aggregateId,
        billingVersion: 2,
        projectId: trace.projectId,
        sourceId: trace.sourceId,
        sourceTraceKey: scopeKey,
        costComplete: (!observedSpan || missingSpanCost) && (trace.costUsageComplete ?? trace.totalCostUsd > 0),
        tokensKnown: (!observedSpan || missingSpanTokens) && (trace.tokenUsageComplete ?? trace.totalTokens > 0),
        traceId: trace.traceId,
        agentId: this.config.agentId,
        ts: trace.endTimeMs,
        model: Object.keys(trace.modelBreakdown)[0] ?? "unknown",
        provider: "unknown",
        promptTokens: 0,
        completionTokens: 0,
        totalTokens: !observedSpan || missingSpanTokens ? trace.totalTokens : 0,
        costUsd:
          (!observedSpan || missingSpanCost) && (trace.totalCostUsd > 0 || trace.costUsageComplete)
            ? trace.totalCostUsd
            : null,
        durationMs: trace.durationMs,
        status: trace.status === "error" ? "error" : "ok",
        sessionId: trace.sessionId,
      };
      newRecords.push(record);
    }

    const changes = new Map<string, CostRecord>();
    for (const row of newRecords) {
      const old = changes.get(row.id) ?? this.recordsById.get(row.id);
      const merged = mergeCharge(old, row);
      if (!old || canonicalize(old) !== canonicalize(merged)) changes.set(row.id, merged);
    }
    for (const [id, row] of changes) {
      this.recordsById.set(id, row);
      this.pending.set(id, row);
    }
    while (this.recordsById.size > this.maxRecords) this.recordsById.delete(this.recordsById.keys().next().value!);
    return [...changes.values()].filter((row) => !row.aggregateParent);
  }

  /** Generate a cost report for a time window */
  generateReport(windowDays?: number): CostReport {
    const days = windowDays ?? 30;
    const cutoff = Date.now() - days * 86400_000;
    const view = reconcileHistorical([...this.recordsById.values()].filter((row) => row.ts >= cutoff));
    const filtered = view.accepted;

    if (filtered.length === 0) {
      return emptyReport(this.config.agentId, cutoff, Date.now());
    }

    const totalCost = filtered.reduce((s, r) => s + (r.costUsd ?? 0), 0);
    const totalTokens = filtered.reduce((s, r) => s + r.totalTokens, 0);
    const calls = filtered.filter((row) => !row.aggregateParent).length;
    const errorCount = filtered.filter((r) => !r.aggregateParent && r.status === "error").length;

    // By model
    const byModel: Record<string, { costUsd: number; tokens: number; calls: number }> = Object.create(null);
    for (const r of filtered) {
      if (!byModel[r.model]) byModel[r.model] = { costUsd: 0, tokens: 0, calls: 0 };
      byModel[r.model]!.costUsd += r.costUsd ?? 0;
      byModel[r.model]!.tokens += r.totalTokens;
      byModel[r.model]!.calls += Number(!r.aggregateParent);
    }

    // By provider
    const byProvider: Record<string, { costUsd: number; tokens: number; calls: number }> = Object.create(null);
    for (const r of filtered) {
      if (!byProvider[r.provider]) byProvider[r.provider] = { costUsd: 0, tokens: 0, calls: 0 };
      byProvider[r.provider]!.costUsd += r.costUsd ?? 0;
      byProvider[r.provider]!.tokens += r.totalTokens;
      byProvider[r.provider]!.calls += Number(!r.aggregateParent);
    }

    // By day
    const byDay = bucketByDay(filtered);

    // Top expensive
    const pricedTraces = new Set<string>();
    const traceAgg = new Map<string, CostReport["topExpensiveTraces"][number]>();
    for (const r of filtered) {
      const key = r.sourceTraceKey ?? billingTraceKey(r.agentId, r);
      const existing = traceAgg.get(key);
      if (r.costUsd !== null) pricedTraces.add(key);
      traceAgg.set(key, {
        traceId: r.traceId,
        projectId: r.projectId,
        sessionId: r.sessionId,
        sourceTraceKey: key,
        costUsd: (existing?.costUsd ?? 0) + (r.costUsd ?? 0),
        model: existing?.model ?? r.model,
        tokens: (existing?.tokens ?? 0) + r.totalTokens,
      });
    }
    const topExpensive = Array.from(pricedTraces, (key) => traceAgg.get(key)!)
      .sort((a, b) => b.costUsd - a.costUsd)
      .slice(0, 10);

    // Anomaly detection
    const anomalies = this.detectAnomalies(filtered, byDay);

    // Recommendations
    const recommendations = this.generateRecommendations(filtered, byModel, totalCost, days);

    const modelReport: CostReport["costByModel"] = Object.create(null);
    const unpricedModels = new Set(
      filtered.filter((r) => priceMissing(r) || (!r.aggregateParent && r.costUsd === null)).map((r) => r.model)
    );
    for (const [model, data] of Object.entries(byModel)) {
      modelReport[model] = {
        ...data,
        avgCostPerCall: unpricedModels.has(model) || data.calls === 0 ? null : data.costUsd / data.calls,
        pctOfTotal: totalCost > 0 ? (data.costUsd / totalCost) * 100 : 0,
      };
    }

    const unpricedCalls = filtered.filter(priceMissing).length;
    const incomplete = unpricedCalls > 0 || view.unresolved.length > 0;
    const unknownTokens = filtered.filter(tokensMissing).length;
    const avgCostPerDay = days > 0 ? totalCost / Math.min(days, byDay.length || 1) : 0;

    return {
      agentId: this.config.agentId,
      periodStart: cutoff,
      periodEnd: Date.now(),
      unpricedCalls,
      callsWithUnknownTokens: unknownTokens,
      costComplete: !incomplete,
      tokenUsageComplete: !unknownTokens && !view.unresolved.length,
      unresolvedHistoricalCalls: view.unresolved.length,
      unresolvedHistoricalUsd: view.unresolved.reduce((sum, row) => sum + (row.costUsd ?? 0), 0),
      totalCostUsd: totalCost,
      totalTokens,
      totalCalls: calls,
      errorCount,
      errorRate: calls ? errorCount / calls : null,
      avgCostPerCall: incomplete || !calls ? null : totalCost / calls,
      avgTokensPerCall: unknownTokens || view.unresolved.length || !calls ? null : totalTokens / calls,
      avgCostPerDay: incomplete ? null : avgCostPerDay,
      projectedMonthlyCostUsd: incomplete ? null : avgCostPerDay * 30,
      costByModel: modelReport,
      costByProvider: byProvider,
      costByDay: byDay,
      anomalies,
      topExpensiveTraces: topExpensive,
      recommendations,
    };
  }

  /** Get current period spend vs budget */
  getBudgetStatus() {
    const now = Date.now();
    let periodStart: number;
    switch (this.config.budgetPeriod) {
      case "daily":
        periodStart = now - 86400_000;
        break;
      case "weekly":
        periodStart = now - 7 * 86400_000;
        break;
      case "monthly":
        periodStart = now - 30 * 86400_000;
        break;
    }

    const view = reconcileHistorical([...this.recordsById.values()].filter((row) => row.ts >= periodStart));
    const spent = view.accepted.reduce((s, r) => s + (r.costUsd ?? 0), 0);
    const complete = view.accepted.length > 0 && view.unresolved.length === 0 && !view.accepted.some(priceMissing);
    const remaining = Math.max(0, this.config.budgetUsd - spent);
    const pctUsed = this.config.budgetUsd !== Infinity ? (spent / this.config.budgetUsd) * 100 : 0;

    return {
      spent,
      budget: this.config.budgetUsd,
      remaining,
      pctUsed,
      periodStart,
      complete,
      remainingWhenComplete: complete ? remaining : null,
    };
  }

  /** Persist to disk */
  flush(): void {
    if (!this.pending.size) return;
    const dir = join(this.config.workspace, ".amc", "agents", this.config.agentId, "costs");
    ensureDir(dir);
    withControlFileLock({
      root: dir,
      name: "cost-records",
      operation: () => {
        const prior = this.storedSnapshot();
        const combined = prior.records;
        const now = Date.now();
        const previousCoverage = readCostCoverage(this.config.workspace, this.config.agentId);
        const fresh = !prior.digest && !previousCoverage;
        const matched = previousCoverage !== null && previousCoverage.recordsSha256 === prior.digest;
        // Unknown old family membership cannot be reconstructed from a truncated store.
        const familyFilter = fresh ? Buffer.alloc(familyFilterBytes) :
          matched && previousCoverage.evictedFamilies ? Buffer.from(previousCoverage.evictedFamilies, "base64") : null;
        let retainedFromMs = fresh ? 0 : matched ? previousCoverage.retainedFromMs : Math.max(now, previousCoverage?.retainedFromMs ?? 0);
        for (const [id, row] of this.pending) combined.set(id, mergeCharge(combined.get(id), row));
        const cutoff = now - this.config.retentionDays * 86400_000;
        const retained = [...combined.values()].filter((r) => r.ts >= cutoff).slice(-this.maxRecords);
        const retainedIds = new Set(retained.map(row => row.id));
        for (const row of combined.values()) {
          if (retainedIds.has(row.id)) continue;
          retainedFromMs = Math.max(retainedFromMs, Math.min(Number.MAX_SAFE_INTEGER, Math.floor(row.ts) + 1));
          if (familyFilter) for (const bit of familyBits(row)) {
            const index = bit >>> 3;
            familyFilter[index] = familyFilter[index]! | (1 << (bit & 7));
          }
        }
        const text = JSON.stringify(retained, null, 2);
        const coverage: CostCoverage = { schema: "amc.watch.cost-coverage/v2", agentId: this.config.agentId,
          recordsSha256: sha256Hex(text), retainedFromMs, evictedFamilies: familyFilter?.toString("base64") ?? null };
        // A reader can accept the coverage only alongside the exact corresponding record bytes.
        writeFileAtomic(join(dir, "cost_coverage.json"), JSON.stringify(coverage), 0o600);
        writeFileAtomic(join(dir, "cost_records.json"), text, 0o600);
        this.recordsById = new Map(retained.map((r) => [r.id, r]));
        this.pending.clear();
      },
    });
  }

  getRecords(since?: number, limit?: number): CostRecord[] {
    let filtered = this.records;
    if (since) filtered = filtered.filter((r) => r.ts >= since);
    if (limit) filtered = filtered.slice(-limit);
    return filtered;
  }

  private storedSnapshot(): { records: Map<string, CostRecord>; digest: string | null } {
    const path = join(this.config.workspace, ".amc", "agents", this.config.agentId, "costs", "cost_records.json");
    if (!pathExists(path)) return { records: new Map(), digest: null };
    const text = readUtf8(path);
    return { records: new Map(parseStoredCosts(text, this.config.agentId).map((row) => [row.id, row])), digest: sha256Hex(text) };
  }
  private loadFromDisk(): void {
    this.recordsById = this.storedSnapshot().records;
  }

  private detectAnomalies(records: CostRecord[], daily: CostBucket[]): CostAnomaly[] {
    const anomalies: CostAnomaly[] = [];

    // Budget warnings
    const budget = this.getBudgetStatus();
    if (budget.pctUsed >= 100) {
      anomalies.push({
        id: randomUUID(),
        type: "budget_exceeded",
        severity: "critical",
        message: `Budget exceeded: $${budget.spent.toFixed(4)} / $${budget.budget.toFixed(2)} (${budget.pctUsed.toFixed(
          0
        )}%)`,
        details: { spent: budget.spent, budget: budget.budget },
        ts: Date.now(),
      });
    } else if (budget.pctUsed >= 80) {
      anomalies.push({
        id: randomUUID(),
        type: "budget_warning",
        severity: "warning",
        message: `Budget warning: $${budget.spent.toFixed(4)} / $${budget.budget.toFixed(2)} (${budget.pctUsed.toFixed(
          0
        )}% used)`,
        details: { spent: budget.spent, budget: budget.budget },
        ts: Date.now(),
      });
    }

    // Daily cost spikes
    if (daily.length >= 3) {
      const costs = daily.map((d) => d.totalCostUsd);
      const avg = costs.reduce((a, b) => a + b, 0) / costs.length;
      const latest = costs[costs.length - 1]!;
      if (latest > avg * 3 && latest > 0.01) {
        anomalies.push({
          id: randomUUID(),
          type: "spike",
          severity: "warning",
          message: `Daily cost spike: $${latest.toFixed(4)} is ${(latest / avg).toFixed(
            1
          )}x the average ($${avg.toFixed(4)})`,
          details: { todayCost: latest, avgCost: avg, ratio: latest / avg },
          ts: Date.now(),
        });
      }

      // Sustained increase (3+ consecutive days of increase)
      if (costs.length >= 4) {
        const recent = costs.slice(-4);
        const isIncreasing = recent.every((v, i) => i === 0 || v > recent[i - 1]!);
        if (isIncreasing && recent[recent.length - 1]! > recent[0]! * 1.5) {
          anomalies.push({
            id: randomUUID(),
            type: "sustained_increase",
            severity: "warning",
            message: `Sustained cost increase over ${recent.length} days: $${recent[0]!.toFixed(4)} → $${recent[
              recent.length - 1
            ]!.toFixed(4)}`,
            details: { trend: recent },
            ts: Date.now(),
          });
        }
      }
    }

    return anomalies;
  }

  private generateRecommendations(
    records: CostRecord[],
    byModel: Record<string, { costUsd: number; tokens: number; calls: number }>,
    totalCost: number,
    _days: number
  ): string[] {
    const recs: string[] = [];

    // Single model dominance
    const models = Object.entries(byModel).sort((a, b) => b[1].costUsd - a[1].costUsd);
    if (models.length === 1 && records.length > 20) {
      recs.push(`Only using ${models[0]![0]}. Consider routing simple tasks to a cheaper model to reduce costs.`);
    }

    // Expensive model for small tasks
    for (const [model, data] of models) {
      const avgTokens = data.calls > 0 ? data.tokens / data.calls : 0;
      if (/opus|gpt-4(?!o-mini)|gpt-4-turbo/i.test(model) && avgTokens < 300 && data.calls > 10) {
        recs.push(
          `${model} used for ${data.calls} calls averaging ${avgTokens.toFixed(
            0
          )} tokens. Switch trivial tasks to a smaller model.`
        );
      }
    }

    // High error cost
    const errorCost = records.filter((r) => r.status === "error").reduce((s, r) => s + (r.costUsd ?? 0), 0);
    if (errorCost > totalCost * 0.1 && errorCost > 0.01) {
      recs.push(
        `$${errorCost.toFixed(4)} (${((errorCost / totalCost) * 100).toFixed(
          1
        )}%) spent on failed calls. Fix error sources to save money.`
      );
    }

    // Prompt caching opportunity
    const highPromptModels = models.filter(([_, d]) => {
      const avgPrompt =
        d.calls > 0 ? records.filter((r) => r.model === _).reduce((s, r) => s + r.promptTokens, 0) / d.calls : 0;
      return avgPrompt > 2000 && d.calls > 20;
    });
    if (highPromptModels.length > 0) {
      recs.push(
        `High prompt token usage detected. Enable prompt caching for ${highPromptModels
          .map(([m]) => m)
          .join(", ")} to reduce input costs.`
      );
    }

    return recs;
  }
}

export function createCostTracker(config: CostTrackerConfig): CostTracker {
  return new CostTracker(config);
}

/* ── Helpers ──────────────────────────────────────────────────────── */

function bucketByDay(records: CostRecord[]): CostBucket[] {
  const dayMap = new Map<string, CostRecord[]>();
  for (const r of records) {
    const dayKey = new Date(r.ts).toISOString().slice(0, 10);
    if (!dayMap.has(dayKey)) dayMap.set(dayKey, []);
    dayMap.get(dayKey)!.push(r);
  }

  return Array.from(dayMap.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([_dayKey, recs]) => {
      const byModel: CostBucket["byModel"] = Object.create(null);
      const byProvider: CostBucket["byProvider"] = Object.create(null);
      for (const r of recs) {
        if (!byModel[r.model]) byModel[r.model] = { costUsd: 0, tokens: 0, calls: 0 };
        byModel[r.model]!.costUsd += r.costUsd ?? 0;
        byModel[r.model]!.tokens += r.totalTokens;
        byModel[r.model]!.calls += Number(!r.aggregateParent);

        if (!byProvider[r.provider]) byProvider[r.provider] = { costUsd: 0, tokens: 0, calls: 0 };
        byProvider[r.provider]!.costUsd += r.costUsd ?? 0;
        byProvider[r.provider]!.tokens += r.totalTokens;
        byProvider[r.provider]!.calls += Number(!r.aggregateParent);
      }
      return {
        startTs: Math.min(...recs.map((r) => r.ts)),
        endTs: Math.max(...recs.map((r) => r.ts)),
        totalCostUsd: recs.reduce((s, r) => s + (r.costUsd ?? 0), 0),
        totalTokens: recs.reduce((s, r) => s + r.totalTokens, 0),
        totalCalls: recs.filter(r=>!r.aggregateParent).length,
        errorCount: recs.filter((r) => !r.aggregateParent && r.status === "error").length,
        byModel,
        byProvider,
      };
    });
}

function emptyReport(agentId: string, start: number, end: number): CostReport {
  return {
    agentId, periodStart: start, periodEnd: end, unpricedCalls: 0, callsWithUnknownTokens: 0,
    costComplete:false,tokenUsageComplete:false,unresolvedHistoricalCalls:0,unresolvedHistoricalUsd:0,
    totalCostUsd: 0, totalTokens: 0, totalCalls: 0, errorCount: 0, errorRate: null,
    avgCostPerCall: null, avgTokensPerCall: null, avgCostPerDay: null, projectedMonthlyCostUsd: null,
    costByModel: {}, costByProvider: {}, costByDay: [], anomalies: [],
    topExpensiveTraces: [], recommendations: ["No cost data available. Connect an observability provider with `amc watch connect`."],
  };
}
