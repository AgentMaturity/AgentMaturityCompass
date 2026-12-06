import { describe, expect, it } from "vitest";
import type { NormalizedSpan, NormalizedTrace } from "../../src/watch/observabilityBridge.js";
import { buildTrace } from "../../src/watch/observabilityUsage.js";
import { mergeTraceRevision } from "../../src/watch/traceRevision.js";

const span = (spanId: string, extra: Partial<NormalizedSpan> = {}): NormalizedSpan => ({
  spanId, traceId: "t1", name: spanId, kind: "llm_call", startTimeMs: 1, endTimeMs: 5, durationMs: 4, status: "ok", ...extra,
});
const bare = (extra: Partial<NormalizedTrace>): NormalizedTrace => ({
  ...buildTrace("t1", [], "s1", "run"), ...extra,
});

describe("mergeTraceRevision", () => {
  it("returns the next trace when nothing was known and the previous one when the revision is identical", () => {
    const next = buildTrace("t1", [span("a")]);
    expect(mergeTraceRevision(undefined, next)).toBe(next);
    const previous = buildTrace("t1", [span("a")]);
    expect(mergeTraceRevision(previous, buildTrace("t1", [span("a")]))).toBe(previous);
  });

  it("keeps the larger or complete cost and token totals when neither revision has spans", () => {
    const previous = bare({ totalCostUsd: 3, costUsageComplete: false, totalTokens: 40, tokenUsageComplete: true });
    const next = bare({ totalCostUsd: 1, costUsageComplete: false, totalTokens: 90, tokenUsageComplete: false, name: "renamed" });
    const merged = mergeTraceRevision(previous, next);
    expect(merged).toMatchObject({ name: "renamed", totalCostUsd: 3, costUsageComplete: false, totalTokens: 40, tokenUsageComplete: true });
    const complete = mergeTraceRevision(previous, bare({ totalCostUsd: 0.5, costUsageComplete: true, totalTokens: 1, tokenUsageComplete: true }));
    expect(complete).toMatchObject({ totalCostUsd: 0.5, costUsageComplete: true, totalTokens: 1, tokenUsageComplete: true });
    const larger = mergeTraceRevision(bare({ totalCostUsd: 1, costUsageComplete: false, totalTokens: 2, tokenUsageComplete: false }),
      bare({ totalCostUsd: 4, costUsageComplete: false, totalTokens: 7, tokenUsageComplete: false }));
    expect(larger).toMatchObject({ totalCostUsd: 4, totalTokens: 7 });
  });

  it("fills sparse span fields from the earlier revision, keeps errors and reported prices", () => {
    const previous = buildTrace("t1", [
      span("a", { model: "m1", provider: "p1", parentSpanId: "root", status: "error", tokenUsage: { prompt: 2, completion: 3, total: 5 },
        costUsd: 0.25, costSource: "reported" }),
      span("b", { costUsd: 0.1, costSource: "estimated", reportedTotalTokens: 9 }),
    ]);
    const next = buildTrace("t1", [
      span("a", { status: "ok", costUsd: 0.5, costSource: "estimated" }),
      span("b", { costUsd: 0.3, costSource: "reported" }),
      span("c", { kind: "tool_call", toolName: "search" }),
    ]);
    const merged = mergeTraceRevision(previous, next);
    const byId = Object.fromEntries(merged.spans.map((s) => [s.spanId, s]));
    expect(byId.a).toMatchObject({ model: "m1", provider: "p1", parentSpanId: "root", status: "error", costUsd: 0.25, costSource: "reported",
      tokenUsage: { total: 5 } });
    expect(byId.b).toMatchObject({ costUsd: 0.3, costSource: "reported", reportedTotalTokens: 9 });
    expect(byId.c?.toolName).toBe("search");
    expect(merged.spans).toHaveLength(3);
    expect(merged.totalCostUsd).toBeCloseTo(0.55);
  });

  it("keeps the old price when the new span omits it, and trace totals when no span measures anything", () => {
    const previous = buildTrace("t1", [span("a", { costUsd: 0.2, costSource: "estimated" })]);
    const merged = mergeTraceRevision(previous, buildTrace("t1", [span("a", { name: "renamed" })]));
    expect(merged.spans[0]).toMatchObject({ name: "renamed", costUsd: 0.2, costSource: "estimated" });

    const unpriced = { ...buildTrace("t1", [span("a")]), totalCostUsd: 2, costUsageComplete: false, totalTokens: 11, tokenUsageComplete: false };
    const later = { ...buildTrace("t1", [span("a", { name: "later" })]), totalCostUsd: 1, costUsageComplete: false, totalTokens: 3, tokenUsageComplete: false };
    const kept = mergeTraceRevision(unpriced, later);
    expect(kept).toMatchObject({ totalCostUsd: 2, costUsageComplete: false, totalTokens: 11, tokenUsageComplete: false });
  });
});
