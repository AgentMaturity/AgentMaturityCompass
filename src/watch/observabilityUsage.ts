import { measuredUsage } from "../budgets/nativeBudgetUsage.js";
import type { NormalizedSpan, NormalizedTrace } from "./observabilityBridge.js";

/* ── Model cost lookup (real pricing as of March 2026) ───────────── */

const MODEL_COSTS_PER_1K: Record<string, { input: number; output: number }> = {
  "gpt-4o": { input: 0.0025, output: 0.01 },
  "gpt-4o-mini": { input: 0.00015, output: 0.0006 },
  "gpt-4-turbo": { input: 0.01, output: 0.03 },
  "gpt-4": { input: 0.03, output: 0.06 },
  "gpt-3.5-turbo": { input: 0.0005, output: 0.0015 },
  "claude-opus-4": { input: 0.015, output: 0.075 },
  "claude-sonnet-4": { input: 0.003, output: 0.015 },
  "claude-haiku-3.5": { input: 0.0008, output: 0.004 },
  "claude-3-opus": { input: 0.015, output: 0.075 },
  "claude-3-sonnet": { input: 0.003, output: 0.015 },
  "claude-3-haiku": { input: 0.00025, output: 0.00125 },
  "gemini-2.0-flash": { input: 0.0001, output: 0.0004 },
  "gemini-1.5-pro": { input: 0.00125, output: 0.005 },
  "gemini-1.5-flash": { input: 0.000075, output: 0.0003 },
  "command-r-plus": { input: 0.003, output: 0.015 },
  "command-r": { input: 0.0005, output: 0.0015 },
  "llama-3.1-70b": { input: 0.00059, output: 0.00079 },
  "llama-3.1-8b": { input: 0.00006, output: 0.00006 },
  "mistral-large": { input: 0.002, output: 0.006 },
  "mixtral-8x7b": { input: 0.0006, output: 0.0006 },
};

// Dated and provider-prefixed model identifiers can match both a family and a more specific model.
const modelPriceKeys = Object.keys(MODEL_COSTS_PER_1K).sort((left, right) => right.length - left.length);

/** Only an exact catalog model, optionally provider-prefixed and date-suffixed, can price observed usage. */
export function knownSpanCost(model: string | undefined, tokens: { prompt: number; completion: number }): number | undefined {
  if (!model) return undefined;
  const normalized = model.toLowerCase().split("/").at(-1)!.replaceAll("_", "-");
  const family = modelPriceKeys.find(key => normalized === key || (normalized.startsWith(key + "-") &&
    /^\d{4}-?\d{2}-?\d{2}$/.test(normalized.slice(key.length + 1))));
  if (!family) return undefined;
  const costs = MODEL_COSTS_PER_1K[family]!;
  return (tokens.prompt * costs.input + tokens.completion * costs.output) / 1000;
}

/** Explicit planning estimate retained for existing callers. Observed cost readbacks use knownSpanCost. */
export function estimateCost(model: string | undefined, tokens: { prompt: number; completion: number }): number {
  return model ? knownSpanCost(model, tokens) ?? (tokens.prompt + tokens.completion) / 1000 * 0.002 : 0;
}

export function normalizeSpanUsage(model: string | undefined, input: number | undefined, output: number | undefined,
  total: number | undefined, cost: number | undefined): Pick<NormalizedSpan, "tokenUsage" | "reportedTotalTokens" | "costUsd" | "costSource"> {
  const usage = measuredUsage({ input_tokens: input, output_tokens: output, total_tokens: total, costUsd: cost }, false);
  const components = measuredUsage({ input_tokens: input, output_tokens: output }, false);
  const estimated = !usage.costKnown && components.tokensKnown ? knownSpanCost(model, {prompt: input!, completion: output!}) : undefined;
  return {
    tokenUsage: usage.tokensKnown && components.tokensKnown ? { prompt: input!, completion: output!, total: usage.tokens } : undefined,
    reportedTotalTokens: usage.tokensKnown && !components.tokensKnown ? usage.tokens : undefined,
    costUsd: usage.costKnown ? usage.cost : estimated,
    costSource: usage.costKnown ? "reported" : estimated !== undefined ? "estimated" : "unknown",
  };
}

/**
 * Token counts from span attributes: OTel GenAI semconv 1.41 names (`gen_ai.usage.*`, with the older prompt/completion
 * names and main's `cache_write`) and OpenInference (`llm.token_count.*`). Cache and reasoning counts are kept apart as
 * reported, never added to input or output, because whether a provider's input count already includes them differs.
 */
export function attributeUsage(model: string | undefined, attrs: Record<string, string | undefined>): Pick<NormalizedSpan, "tokenUsage" | "tokenDetails" | "reportedTotalTokens" | "costUsd" | "costSource"> {
  function firstNumber(validate: (value: number) => boolean, keys: string[]): number | undefined {
    for (const key of keys) {
      const raw = attrs[key]?.trim();
      if (!raw) continue;
      const value = Number(raw);
      if (value >= 0 && validate(value)) return value;
    }
    return undefined;
  }
  const count = (...keys: string[]) => firstNumber(Number.isSafeInteger, keys);
  const details = Object.entries({
    cacheRead: count("gen_ai.usage.cache_read.input_tokens", "llm.token_count.prompt_details.cache_read"),
    cacheWrite: count("gen_ai.usage.cache_creation.input_tokens", "gen_ai.usage.cache_write.input_tokens", "llm.token_count.prompt_details.cache_write"),
    reasoning: count("gen_ai.usage.reasoning.output_tokens", "llm.token_count.completion_details.reasoning"),
  }).filter((entry): entry is [string, number] => entry[1] !== undefined);
  return { ...(details.length > 0 ? { tokenDetails: Object.fromEntries(details) } : {}), ...normalizeSpanUsage(model,
    count("gen_ai.usage.input_tokens", "gen_ai.usage.prompt_tokens", "llm.token_count.prompt"),
    count("gen_ai.usage.output_tokens", "gen_ai.usage.completion_tokens", "llm.token_count.completion"),
    count("gen_ai.usage.total_tokens", "llm.token_count.total"), firstNumber(Number.isFinite, ["gen_ai.usage.cost", "llm.cost.total", "llm.cost"])) };
}

interface EconomicNode {
  id: string;
  parentId?: string;
  cost: boolean;
  tokens: boolean;
  call: boolean;
  costComplete?: boolean;
  tokensComplete?: boolean;
}

/** Allocate each reported signal at its deepest measured nodes. A complementary ancestor amount covers the subtree once. */
export function attributeEconomicNodes(nodes: EconomicNode[]) {
  const byId = new Map(nodes.map((node) => [node.id, node]));
  function ancestors(matches: (node: EconomicNode) => boolean) {
    const marked = new Set<string>();
    for (const node of nodes) {
      if (!matches(node)) continue;
      const visited = new Set([node.id]);
      let id = node.parentId;
      while (id && byId.has(id) && !visited.has(id) && !marked.has(id)) {
        marked.add(id);
        visited.add(id);
        id = byId.get(id)?.parentId;
      }
    }
    return marked;
  }
  const costParents = ancestors((node) => node.cost),
    tokenParents = ancestors((node) => node.tokens);
  const callParents = ancestors((node) => node.call || node.tokens || node.cost);
  function coverage(signal: "cost" | "tokens", parents: Set<string>) {
    const covered = new Map<string, boolean>();
    for (const node of nodes) {
      const visited = new Set<string>();
      let id: string | undefined = node.id,
        known = false;
      while (id && !visited.has(id)) {
        if (covered.has(id)) {
          known = covered.get(id)!;
          break;
        }
        const candidate = byId.get(id);
        if (!candidate) break;
        visited.add(id);
        const complete = signal === "cost" ? candidate.costComplete : candidate.tokensComplete;
        if (candidate[signal] && complete !== false && !parents.has(id)) {
          known = true;
          break;
        }
        id = candidate.parentId;
      }
      for (const part of visited) covered.set(part, known);
    }
    return covered;
  }
  const costs = coverage("cost", costParents),
    tokens = coverage("tokens", tokenParents);
  return new Map(
    nodes.map((node) => [
      node.id,
      {
        call: (node.call || node.cost || node.tokens) && !callParents.has(node.id),
        cost: node.cost && !costParents.has(node.id),
        tokens: node.tokens && !tokenParents.has(node.id),
        costCovered: costs.get(node.id) === true,
        tokensCovered: tokens.get(node.id) === true,
      },
    ])
  );
}

export function buildTrace(
  traceId: string,
  spans: NormalizedSpan[],
  sessionId?: string,
  name?: string
): NormalizedTrace {
  const identity = (span: NormalizedSpan, spanId = span.spanId): string => JSON.stringify([span.traceId, spanId]);
  spans = [...new Map(spans.map((span) => [identity(span), span])).values()];
  const usage = new Map(
    spans.map((span) => [
      identity(span),
      measuredUsage(
        {
          total_tokens: span.tokenUsage?.total ?? span.reportedTotalTokens,
          input_tokens: span.tokenUsage?.prompt,
          output_tokens: span.tokenUsage?.completion,
          costUsd: span.costUsd,
        },
        false
      ),
    ])
  );
  const allocations = attributeEconomicNodes(
    spans.map((span) => {
      const measured = usage.get(identity(span))!;
      return {
        id: identity(span),
        parentId: span.parentSpanId ? identity(span, span.parentSpanId) : undefined,
        cost: measured.costKnown,
        tokens: measured.tokensKnown,
        call: span.kind === "llm_call",
      };
    })
  );
  spans = spans.map((span) => ({
    ...span,
    costUsd: usage.get(identity(span))!.costKnown ? span.costUsd : undefined,
    costSource: usage.get(identity(span))!.costKnown ? span.costSource ?? "reported" : "unknown",
  }));
  if (spans.length === 0) {
    return {
      traceId,
      sessionId,
      name,
      startTimeMs: 0,
      endTimeMs: 0,
      durationMs: 0,
      status: "unknown",
      spans: [],
      totalTokens: 0,
      totalCostUsd: 0,
      modelBreakdown: {},
      tokenUsageComplete: false,
      costUsageComplete: false,
      errorCount: 0,
      toolCallCount: 0,
      llmCallCount: 0,
    };
  }

  const startTimeMs = Math.min(...spans.map((s) => s.startTimeMs));
  const endTimeMs = Math.max(...spans.map((s) => s.endTimeMs));
  const modelBreakdown: Record<string, { tokens: number; costUsd: number; calls: number }> = Object.create(null);
  let totalTokens = 0;
  let totalCost = 0;
  let errorCount = 0;
  let toolCallCount = 0;
  let llmCallCount = 0;
  let usageSpanCount = 0;
  let tokenUsageComplete = true;
  let costUsageComplete = true;

  for (const span of spans) {
    if (span.status === "error") errorCount++;
    if (span.kind === "tool_call") toolCallCount++;
    if (span.kind === "llm_call") llmCallCount++;

    const allocation = allocations.get(identity(span))!;
    if (!allocation.call && !allocation.tokens && !allocation.cost) continue;
    const measured = usage.get(identity(span))!;
    const tokens = allocation.tokens ? measured.tokens : 0;
    const cost = allocation.cost ? measured.cost : 0;
    usageSpanCount += Number(allocation.call);
    totalTokens += tokens;
    totalCost += cost;
    if (allocation.call) {
      tokenUsageComplete &&= allocation.tokensCovered;
      costUsageComplete &&= allocation.costCovered;
    }
    if (span.model) {
      const key = span.model;
      if (!modelBreakdown[key]) modelBreakdown[key] = { tokens: 0, costUsd: 0, calls: 0 };
      modelBreakdown[key]!.tokens += tokens;
      modelBreakdown[key]!.costUsd += cost;
      modelBreakdown[key]!.calls += Number(allocation.call);
    }
  }

  const hasError = spans.some((s) => s.status === "error");

  return {
    traceId,
    sessionId,
    name,
    startTimeMs,
    endTimeMs,
    durationMs: endTimeMs - startTimeMs,
    status: hasError ? "error" : "ok",
    spans,
    totalTokens,
    totalCostUsd: totalCost,
    tokenUsageComplete: usageSpanCount > 0 && tokenUsageComplete,
    costUsageComplete: usageSpanCount > 0 && costUsageComplete,
    modelBreakdown,
    errorCount,
    toolCallCount,
    llmCallCount,
  };
}

