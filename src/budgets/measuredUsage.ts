/** Shared by signed budgets, gateway leases and outcome reports. No ledger access on import. */
export const BRIDGE_COPY = "bridge-copy";

export function isBridgeReceipt(row: { runtime: string; event_type: string }, meta: Record<string, unknown>): boolean {
  return row.runtime === "gateway" && (row.event_type === "llm_request" || row.event_type === "llm_response") &&
    meta.billingRole === BRIDGE_COPY;
}

/** Rehearsals consume their real provider budget but never count as ordinary operational activity. */
export function excludeFromLiveTraffic(row: { runtime: string; event_type: string }, meta: Record<string, unknown>): boolean {
  return isBridgeReceipt(row, meta) || (row.runtime === "gateway" && meta.practiceBatch !== undefined) ||
    meta.auditType === "VOICE_LIVEKIT_V1" || meta.auditType === "EVAL_CONVERSATION_V1" || meta.auditType === "EVAL_STATION_V1" ||
    meta.reviewedExample === true || meta.caseExecution != null;
}

export const usageNumber = (value: unknown): number | null => typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
const first = (row: Record<string, unknown>, keys: readonly string[]): number | null => {
  for (const key of keys) if (row[key] !== undefined && row[key] !== null) return usageNumber(row[key]);
  return null;
};

/** Totals win over components; aliases and reasoning subsets are never added twice. */
export function measuredUsage(value: unknown, native: boolean): { tokens: number; tokensKnown: boolean; cost: number; costKnown: boolean } {
  const usage = value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
  const total = first(usage, ["total_tokens", "totalTokens"]);
  const input = first(usage, ["inputTokens", "input_tokens", "prompt_tokens"]);
  const output = first(usage, ["outputTokens", "output_tokens", "completion_tokens"]);
  const components = (input ?? 0) + (output ?? 0) + (native ? (usageNumber(usage.cacheReadTokens) ?? 0) + (usageNumber(usage.cacheWriteTokens) ?? 0) : 0);
  const tokens = total ?? components;
  // Historical native 0/0 cannot distinguish missing usage from measured zero.
  const reported = usage.reported !== false && (!native || usage.reported === true || tokens > 0);
  const cost = first(usage, ["cost_usd", "costUsd", "total_cost_usd", "totalCostUsd"]);
  return { tokens, tokensKnown: reported && usage.complete !== false && (total !== null || (input !== null && output !== null)), cost: cost ?? 0, costKnown: cost !== null };
}
