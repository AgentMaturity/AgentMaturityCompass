/**
 * About what a request used when its AI never said it, for a limit that a person set for himself (`--stop uncounted:about`,
 * src/agent/runLimits.ts). An answer that was stopped, a refused and a failed request report nothing. A strict limit ends the
 * session at such a request. A person's own limit counts it by an estimate on the high side: what went to the AI by its size in
 * the record, and what had arrived. A request that never left counts nothing. The signed budgets keep a stricter number of their own.
 */
import { priorTokensOf, type RunCostView, type RunLimits } from "../agent/runLimits.js";
import { PDF_MEDIA_TYPE } from "../attachments/nativeImageInput.js";
import { readEventPayload } from "../session/eventPayload.js";
import { parseRequestHeaderMeta } from "../session/requestHeaderMeta.js";
import { extractEnvelope } from "../session/sessionTypes.js";
import { sessionTokenCounts, stepUsage } from "../session/sessionTokenCounts.js";
import type { EvidenceEvent } from "../types.js";
import { usageNumber } from "./measuredUsage.js";
import { budgetMeta } from "./nativeBudgetUsage.js";
import { estimateNativeUsage, type NativeCostProjection } from "./nativeCostProjection.js";
import { PICTURE_TOKENS } from "./pictureTokens.js";

/** Text is about four bytes for a token and code about three, so three is on the high side. */
const BYTES_PER_TOKEN = 3;
/** A PDF costs by its pages, and AMC does not count them: a hundred full pages at most, as in src/session/memoryParts.ts. */
const PDF_TOKENS = 100 * 3_000;

interface About { readonly input: number; readonly output: number }
interface Requests { readonly rows: ReadonlyMap<string, EvidenceEvent>; readonly outcomes: ReadonlyMap<string, EvidenceEvent> }

/** The rows by their ids, and the outcome of each request by the id of its header. */
export function requestsOf(rows: readonly EvidenceEvent[]): Requests {
  return { rows: new Map(rows.map(row => [row.id, row])), outcomes: new Map(rows.flatMap(row =>
    row.event_type === "request/response" || row.event_type === "request/failure" ? [[String(budgetMeta(row).headerEventId), row] as const] : [])) };
}

/** Words that were erased since count nothing here: nobody can tell their size any more. */
function rowTokens(workspace: string, row: EvidenceEvent | undefined): number {
  if (row === undefined) return 0;
  const file = row.event_type === "user/attachment", pdf = file && budgetMeta(row).mimeType === PDF_MEDIA_TYPE;
  if (file && !pdf) return PICTURE_TOKENS;
  const read = readEventPayload(workspace, row), tokens = read.status === "ok" ? Math.ceil(read.bytes.length / BYTES_PER_TOKEN) : 0;
  return pdf ? Math.min(tokens, PDF_TOKENS) : tokens;
}

/** A settled request keeps its estimate, so its words are read once. */
const estimated = new WeakMap<EvidenceEvent, About>();

function aboutRequest(workspace: string, { rows, outcomes }: Requests, header: EvidenceEvent): About {
  const outcome = outcomes.get(header.id), known = outcome && estimated.get(outcome);
  if (known) return known;
  const meta = outcome ? budgetMeta(outcome) : {}, sent = parseRequestHeaderMeta(header.meta_json);
  if (meta.dispatchAttempted === false || meta.connectFailed !== undefined || meta.residency !== undefined || sent === null) return { input: 0, output: 0 };
  const count = (ids: Iterable<string>): number => [...ids].reduce((sum, id) => sum + rowTokens(workspace, rows.get(id)), 0);
  const usage = (meta.usage ?? {}) as Record<string, unknown>, said = usage.reported === true;
  const told = said ? [usage.inputTokens, usage.cacheReadTokens, usage.cacheWriteTokens].reduce<number>((sum, one) => sum + (usageNumber(one) ?? 0), 0) : 0;
  const blocks = Array.isArray(meta.blocks) ? (meta.blocks as { eventId?: unknown }[]).map(block => String(block.eventId)) : [];
  const about = { input: told > 0 ? told : count(new Set([sent.systemPromptEventId, ...sent.sourceEventIds, ...(sent.toolSchemaEventId === null ? [] : [sent.toolSchemaEventId])])),
    output: Math.max(said ? usageNumber(usage.outputTokens) ?? 0 : 0, count(blocks)) };
  if (outcome) estimated.set(outcome, about);
  return about;
}

/** What the steps without a report used, of one step when `only` names its row. */
function aboutSteps(workspace: string, rows: readonly EvidenceEvent[], only?: EvidenceEvent): number {
  const steps = new Set((only ? [only] : rows).flatMap(row => {
    if (row.event_type !== "step/end" || stepUsage(rows, row) !== null) return [];
    const at = extractEnvelope(row.meta_json);
    return at === null ? [] : [`${at.turn}.${at.step}`];
  }));
  if (steps.size === 0) return 0;
  const requests = requestsOf(rows);
  return rows.filter(row => { if (row.event_type !== "request/header") return false;
    const at = extractEnvelope(row.meta_json); return at !== null && steps.has(`${at.turn}.${at.step}`); })
    .reduce((sum, header) => { const { input, output } = aboutRequest(workspace, requests, header); return sum + input + output; }, 0);
}

/** What the last step used, for a step whose answer brought no number to the one who asked. Null when nobody can tell. */
export function lastStepTokens(workspace: string, rows: readonly EvidenceEvent[], about: boolean): { readonly tokens: number; readonly about?: true } | null {
  const end = rows.filter(row => row.event_type === "step/end").at(-1), usage = end && stepUsage(rows, end);
  if (usage) return { tokens: usage.inputTokens + usage.outputTokens + (usage.cacheRead ?? 0) + (usage.cacheWrite ?? 0) };
  return end && about ? { tokens: aboutSteps(workspace, rows, end), about: true } : null;
}

/** What a session used before, for a program that goes on with it. */
export function priorUse(workspace: string, limits: RunLimits, rows: readonly EvidenceEvent[]): { readonly priorTokens: number; readonly priorUnmeasured: boolean; readonly priorAbout?: true } {
  const prior = priorTokensOf(sessionTokenCounts(rows));
  return !prior.priorUnmeasured || limits.about !== true ? prior
    : { priorTokens: prior.priorTokens + aboutSteps(workspace, rows), priorUnmeasured: false, priorAbout: true };
}

/** The cost with an estimate for each request whose AI said nothing. A request without a known price stays unknown. */
export function aboutCost(workspace: string, requests: Requests, cost: NativeCostProjection): RunCostView & { readonly estimatedRequests: number } {
  let usd = cost.attributedSubtotalUsd ?? 0, unknown = 0, estimatedRequests = 0;
  if (cost.status !== "invalid") for (const request of cost.requests) {
    if (request.attributedCostUsd !== null) continue;
    const row = request.headerEventId === null ? undefined : requests.rows.get(request.headerEventId);
    const price = row && parseRequestHeaderMeta(row.meta_json)?.modelMetadata, use = row && aboutRequest(workspace, requests, row);
    const about = use && use.input + use.output === 0 ? { estimatedCostUsd: 0 } : use && estimateNativeUsage(price,
      { reported: true, complete: true, inputTokens: use.input, outputTokens: use.output, cacheReadTokens: 0, cacheWriteTokens: 0 });
    // A company with two periods of the day has two prices. The higher one counts.
    const amount = request.estimatedRangeUsd?.high ?? (about && ("estimatedRangeUsd" in about ? about.estimatedRangeUsd?.high : undefined)) ?? about?.estimatedCostUsd ?? null;
    if (amount === null) unknown++; else if (amount > 0) { usd += amount; estimatedRequests++; }
  }
  const complete = cost.status !== "invalid" && unknown === 0;
  return { status: complete ? "complete" : cost.status === "invalid" ? "invalid" : "partial", attributedSubtotalUsd: usd,
    partialRequests: 0, unknownRequests: unknown, estimatedRequests };
}
