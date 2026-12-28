/**
 * What the searches cost that Claude or OpenAI made for an agent (src/tools/companySearch.ts), from the signed rows of its
 * chat. The row before a question names the most that it can cost, and that counts until the row after it says the price.
 */
import type { RunCostView } from "../agent/runLimits.js";
import type { EvidenceEvent } from "../types.js";

/** The row that says what one question cost. */
export const SEARCH_COST = "NATIVE_WEB_SEARCH_COST";

/** In dollars, for the chats that `mine` names. Throws when a price cannot be read: a sum without it would be too small. */
export function searchesUsd(rows: readonly EvidenceEvent[], mine: (sessionId: string) => boolean, since = 0): number {
  const prices = new Map<string, number>();
  for (const { event_type, session_id, meta_json, ts } of rows) {
    if (event_type !== "audit" || ts < since || !meta_json.includes('"usd"') || !mine(session_id)) continue;
    const { auditType, token, request, usd } = JSON.parse(meta_json) as Record<string, unknown>;
    if ((auditType !== "NATIVE_WEB_EGRESS" && auditType !== SEARCH_COST) || usd === undefined) continue;
    if (typeof usd !== "number" || !(usd >= 0)) throw new Error("The price of a search cannot be read.");
    prices.set(`${session_id} ${String(token)} ${String(request)}`, usd);
  }
  return [...prices.values()].reduce((sum, one) => sum + one, 0);
}

/** The cost of a chat together with its searches, for a limit in dollars. */
export function withSearches(rows: readonly EvidenceEvent[], sessionId: string, cost: RunCostView): RunCostView {
  const usd = searchesUsd(rows, id => id === sessionId);
  return usd === 0 ? cost : { ...cost, attributedSubtotalUsd: (cost.attributedSubtotalUsd ?? 0) + usd };
}
