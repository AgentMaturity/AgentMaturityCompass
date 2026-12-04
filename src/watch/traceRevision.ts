import { canonicalize } from "../utils/json.js";
import type { NormalizedTrace } from "./observabilityBridge.js";
import { buildTrace } from "./observabilityUsage.js";

/** Keep known components when a provider sends a sparse later revision of the same scoped trace. */
export function mergeTraceRevision(previous: NormalizedTrace | undefined, next: NormalizedTrace): NormalizedTrace {
  if (!previous) return next;
  if (canonicalize(previous) === canonicalize(next)) return previous;
  const cost =
    next.costUsageComplete || (!previous.costUsageComplete && next.totalCostUsd >= previous.totalCostUsd)
      ? next
      : previous;
  const tokens =
    next.tokenUsageComplete || (!previous.tokenUsageComplete && next.totalTokens >= previous.totalTokens)
      ? next
      : previous;
  if (!previous.spans.length && !next.spans.length)
    return {
      ...next,
      totalCostUsd: cost.totalCostUsd,
      costUsageComplete: cost.costUsageComplete,
      totalTokens: tokens.totalTokens,
      tokenUsageComplete: tokens.tokenUsageComplete,
    };
  const bySpan = new Map(previous.spans.map((span) => [span.spanId, span]));
  for (const span of next.spans) {
    const old = bySpan.get(span.spanId);
    if (!old) {
      bySpan.set(span.spanId, span);
      continue;
    }
    const retainPrice =
      old.costUsd !== undefined &&
      (span.costUsd === undefined || (old.costSource === "reported" && span.costSource === "estimated"));
    bySpan.set(span.spanId, {
      ...old,
      ...span,
      model: span.model ?? old.model,
      provider: span.provider ?? old.provider,
      parentSpanId: span.parentSpanId ?? old.parentSpanId,
      status: old.status === "error" ? "error" : span.status,
      tokenUsage: span.tokenUsage ?? old.tokenUsage,
      reportedTotalTokens: span.reportedTotalTokens ?? old.reportedTotalTokens,
      costUsd: retainPrice ? old.costUsd : span.costUsd,
      costSource: retainPrice ? old.costSource : span.costSource,
    });
  }
  const spans = [...bySpan.values()];
  const summary = buildTrace(next.traceId, spans, next.sessionId, next.name);
  if (!spans.some((span) => span.costUsd !== undefined)) {
    summary.totalCostUsd = cost.totalCostUsd;
    summary.costUsageComplete = cost.costUsageComplete;
  }
  if (!spans.some((span) => span.tokenUsage !== undefined || span.reportedTotalTokens !== undefined)) {
    summary.totalTokens = tokens.totalTokens;
    summary.tokenUsageComplete = tokens.tokenUsageComplete;
  }
  return { ...previous, ...next, ...summary };
}
