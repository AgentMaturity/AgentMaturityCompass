import type { CostBucket, CostRecord, CostReport } from "./costTracker.js";

export function groupCosts(records: CostRecord[], field: "model" | "provider"): CostBucket["byModel"] {
  const groups: CostBucket["byModel"] = Object.create(null);
  for (const record of records) {
    const key = record[field];
    const group = groups[key] ??= { costUsd: 0, tokens: 0, calls: 0 };
    group.costUsd += record.costUsd ?? 0;
    group.tokens += record.totalTokens;
    group.calls += Number(!record.aggregateParent);
  }
  return groups;
}

export function bucketByDay(records: CostRecord[]): CostBucket[] {
  const dayMap = new Map<string, CostRecord[]>();
  for (const r of records) {
    const dayKey = new Date(r.ts).toISOString().slice(0, 10);
    if (!dayMap.has(dayKey)) dayMap.set(dayKey, []);
    dayMap.get(dayKey)!.push(r);
  }

  return Array.from(dayMap.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([_dayKey, recs]) => {
      return {
        startTs: Math.min(...recs.map((r) => r.ts)),
        endTs: Math.max(...recs.map((r) => r.ts)),
        totalCostUsd: recs.reduce((s, r) => s + (r.costUsd ?? 0), 0),
        totalTokens: recs.reduce((s, r) => s + r.totalTokens, 0),
        totalCalls: recs.filter(r=>!r.aggregateParent).length,
        errorCount: recs.filter((r) => !r.aggregateParent && r.status === "error").length,
        byModel: groupCosts(recs, "model"),
        byProvider: groupCosts(recs, "provider"),
      };
    });
}

export function emptyReport(agentId: string, start: number, end: number): CostReport {
  return {
    agentId, periodStart: start, periodEnd: end, unpricedCalls: 0, callsWithUnknownTokens: 0,
    costComplete:false,tokenUsageComplete:false,unresolvedHistoricalCalls:0,unresolvedHistoricalUsd:0,
    totalCostUsd: 0, totalTokens: 0, totalCalls: 0, errorCount: 0, errorRate: null,
    avgCostPerCall: null, avgTokensPerCall: null, avgCostPerDay: null, projectedMonthlyCostUsd: null,
    costByModel: {}, costByProvider: {}, costByDay: [], anomalies: [],
    topExpensiveTraces: [], recommendations: ["No cost data available. Connect an observability provider with `amc watch connect`."],
  };
}
