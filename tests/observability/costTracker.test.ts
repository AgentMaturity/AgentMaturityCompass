import { mkdtempSync,rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { describe, it, expect } from "vitest";
import { CostTracker } from "../../src/observability/costTracker.js";
import type { NormalizedTrace } from "../../src/watch/observabilityBridge.js";

function makeTrace(overrides?: Partial<NormalizedTrace>): NormalizedTrace {
  return {
    traceId: "t-" + Math.random().toString(36).slice(2, 8),
    startTimeMs: Date.now() - 1000,
    endTimeMs: Date.now(),
    durationMs: 1000,
    status: "ok",
    spans: [{
      spanId: "s1", traceId: "t1", name: "chat", kind: "llm_call",
      startTimeMs: Date.now() - 500, endTimeMs: Date.now(), durationMs: 500,
      status: "ok", model: "gpt-4o",
      tokenUsage: { prompt: 500, completion: 200, total: 700 },
      costUsd: 0.0033,
    }],
    totalTokens: 700,
    totalCostUsd: 0.0033,
    modelBreakdown: { "gpt-4o": { tokens: 700, costUsd: 0.0033, calls: 1 } },
    errorCount: 0, toolCallCount: 0, llmCallCount: 1,
    ...overrides,
  };
}

describe("CostTracker", () => {
  it("deduplicates replays, merges independent writers, settles a late price and keeps projects separate",()=>{
    const workspace=mkdtempSync(join(tmpdir(),"amc-charge-replay-"));
    try {
      const open=()=>new CostTracker({workspace,agentId:"support"});
      const first=open(), second=open(),trace=makeTrace({projectId:"p"}),other=makeTrace({projectId:"q",traceId:trace.traceId});
      trace.spans[0]!.costUsd=undefined;trace.spans[0]!.costSource="unknown";
      first.recordTrace(trace);expect(first.recordTrace(trace)).toEqual([]);
      second.recordTrace(other);second.flush();first.flush();
      const reloaded=open();expect(reloaded.generateReport().totalCalls).toBe(2);
      trace.spans[0]!.costUsd=0.005;trace.spans[0]!.costSource="reported";
      expect(reloaded.recordTrace(trace)).toHaveLength(1);reloaded.flush();
      expect(open().generateReport()).toMatchObject({totalCalls:2,unpricedCalls:0});
      expect(open().recordTrace(trace)).toEqual([]);
      trace.spans[0]!.costUsd=2;expect(()=>open().recordTrace(trace)).toThrow(/conflicting/i);
    } finally {rmSync(workspace,{recursive:true,force:true});}
  });
  it("records trace costs", () => {
    const tracker = new CostTracker({ workspace: "/tmp/test-amc-cost", agentId: "test" });
    const records = tracker.recordTrace(makeTrace());
    expect(records.length).toBeGreaterThan(0);
    expect(records[0]!.costUsd).toBeGreaterThan(0);
    expect(records[0]!.model).toBe("gpt-4o");
  });

  it("generates a report with model breakdown", () => {
    const tracker = new CostTracker({ workspace: "/tmp/test-amc-cost2", agentId: "test" });
    for (let i = 0; i < 5; i++) tracker.recordTrace(makeTrace());
    const report = tracker.generateReport(7);
    expect(report.totalCalls).toBeGreaterThanOrEqual(5);
    expect(report.totalCostUsd).toBeGreaterThan(0);
    expect(report.costByModel["gpt-4o"]).toBeDefined();
    expect(report.errorRate).toBe(0);
    expect(report.costByModel["gpt-4o"]!.pctOfTotal).toBeCloseTo(100, 0);
  });

  it("calculates budget status", () => {
    const tracker = new CostTracker({ workspace: "/tmp/test-amc-cost3", agentId: "test", budgetUsd: 1.0, budgetPeriod: "monthly" });
    tracker.recordTrace(makeTrace());
    const status = tracker.getBudgetStatus();
    expect(status.spent).toBeGreaterThan(0);
    expect(status.remaining).toBeLessThan(1.0);
    expect(status.pctUsed).toBeGreaterThan(0);
  });

  it("detects budget exceeded anomaly", () => {
    const tracker = new CostTracker({ workspace: "/tmp/test-amc-cost4", agentId: "test", budgetUsd: 0.001 });
    tracker.recordTrace(makeTrace());
    const report = tracker.generateReport(7);
    const budgetAnomaly = report.anomalies.find((a) => a.type === "budget_exceeded");
    expect(budgetAnomaly).toBeDefined();
  });

  it("generates recommendations for single model usage", () => {
    const tracker = new CostTracker({ workspace: "/tmp/test-amc-cost5", agentId: "test" });
    for (let i = 0; i < 25; i++) tracker.recordTrace(makeTrace());
    const report = tracker.generateReport(7);
    expect(report.recommendations.length).toBeGreaterThan(0);
  });

  it("includes failed unpriced attempts without inventing dollars, and sums all attributed spans in a trace", () => {
    const tracker = new CostTracker({workspace: "/nonexistent-pricing-fixture", agentId: "price-fixture"});
    const trace = makeTrace(), template = trace.spans[0]!;
    trace.spans = [{...template,costUsd: 5}, {...template,spanId: "s2",costUsd: 1},
      {...template,spanId:"s3",status:"error",model:"unpriced",costSource:"unknown",costUsd:undefined,tokenUsage:undefined}];
    tracker.recordTrace(trace);
    expect(tracker.generateReport()).toMatchObject({totalCalls:3,errorCount:1,totalCostUsd:6,unpricedCalls:1,
      callsWithUnknownTokens:1,avgCostPerCall:null,projectedMonthlyCostUsd:null,topExpensiveTraces:[{costUsd:6}]});
  });

  it("handles empty state gracefully", () => {
    const tracker = new CostTracker({ workspace: "/tmp/test-amc-cost-empty", agentId: "empty" });
    const report = tracker.generateReport(30);
    expect(report.totalCalls).toBe(0);
    expect(report.totalCostUsd).toBe(0);
    expect(report.errorRate).toBeNull(); // no calls: not measured, not a clean 0
    expect(report.recommendations.length).toBeGreaterThan(0);
  });
});
