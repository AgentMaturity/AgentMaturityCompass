/**
 * History rule 2 (src/session/historyRule.ts), as request assembly applies it. Shared by the send and derive paths
 * through `resolveRequestSources`, so a request and its later re-derivation skip and sign exactly the same rows.
 */
import type { EvidenceEvent } from "../../types.js";
import { extractEnvelope } from "../../session/sessionTypes.js";
import { failedRequestBlocks } from "../../session/historyRule.js";
import { readRecordedAnthropicThinking } from "../../session/anthropicThinkingMeta.js";
import { sha256Hex } from "../../utils/hash.js";
import type { ReplayedAnthropicThinking } from "./requestSpec.js";

const ANTHROPIC_ENCODER = "anthropic-messages";

interface HistoryRuleTwo {
  /** Blocks recorded by a failed request, and whether the loop asked it again (HP-54). */
  readonly failed: ReadonlyMap<string, boolean>;
  /** Blocks recorded by an `anthropic-messages` request, with that request's header id (HP-53). */
  readonly anthropicBlocks: ReadonlyMap<string, string>;
  /** The turn of the request being built: the cutoff row's turn. */
  readonly turn: number | null;
}

function metaOf(row: EvidenceEvent | undefined): Record<string, unknown> {
  try { return row === undefined ? {} : JSON.parse(row.meta_json) as Record<string, unknown>; } catch { return {}; }
}

export function historyRuleTwo(prefix: readonly EvidenceEvent[]): HistoryRuleTwo {
  const byId = new Map(prefix.map(row => [row.id, row] as const));
  const anthropicBlocks = new Map<string, string>();
  for (const row of prefix) {
    if (row.event_type !== "request/response" && row.event_type !== "request/failure") continue;
    const meta = metaOf(row), headerId = meta.headerEventId;
    if (typeof headerId !== "string" || metaOf(byId.get(headerId)).encoderId !== ANTHROPIC_ENCODER || !Array.isArray(meta.blocks)) continue;
    for (const block of meta.blocks as { eventId?: unknown }[]) if (typeof block?.eventId === "string") anthropicBlocks.set(block.eventId, headerId);
  }
  const cutoff = prefix[prefix.length - 1];
  return { failed: failedRequestBlocks(prefix), anthropicBlocks, turn: cutoff === undefined ? null : extractEnvelope(cutoff.meta_json)?.turn ?? null };
}

/**
 * Whether rule 2 keeps this row out of the request: a partial reply the loop asked again (HP-54), a tool call recorded
 * by any failed request (it never ran, so it has no result and would go out as a dangling tool_use, which providers
 * refuse), or an Anthropic thinking block of an earlier turn (HP-53; Anthropic needs thinking back only within the
 * current tool-use turn).
 */
export function skippedByRuleTwo(rule: HistoryRuleTwo, row: EvidenceEvent, kind: string): boolean {
  const failed = rule.failed.get(row.id);
  if (failed === true || (failed === false && kind === "tool_use")) return true;
  if (kind !== "thinking" || !rule.anthropicBlocks.has(row.id)) return false;
  return rule.turn === null || extractEnvelope(row.meta_json)?.turn !== rule.turn;
}

/**
 * The recorded signature or redacted data of a current-turn Anthropic thinking row, checked against its own signed
 * payload and the earlier request whose response recorded it; null when the row records none (the encoder then refuses
 * the part), or an error when the record is inconsistent.
 */
export function replayedAnthropicThinking(rule: HistoryRuleTwo, input: {
  readonly row: EvidenceEvent; readonly role: string; readonly entrySha256: string; readonly bytes: Buffer;
  readonly events: readonly EvidenceEvent[];
}): { readonly anthropic: ReplayedAnthropicThinking; readonly headerEventId: string } | { readonly error: string } | null {
  const { row, bytes, events } = input, raw = metaOf(row).anthropic;
  if (raw === undefined) return null;
  const fail = { error: "Anthropic thinking replay does not resolve to its original signed block and earlier request" };
  const text = bytes.toString("utf8"), recorded = readRecordedAnthropicThinking(raw, text);
  if (recorded === null || row.event_type !== "assistant/block" || input.role !== "assistant" || sha256Hex(bytes) !== row.payload_sha256
      || input.entrySha256 !== row.payload_sha256 || rule.anthropicBlocks.get(row.id) !== recorded.headerEventId) return fail;
  const headerIndex = events.findIndex(event => event.id === recorded.headerEventId), header = events[headerIndex];
  const model = metaOf(header).model;
  if (header === undefined || header.event_type !== "request/header" || headerIndex >= events.indexOf(row) || typeof model !== "string") return fail;
  return {
    anthropic: recorded.signature !== undefined ? { signature: recorded.signature, model } : { redactedData: recorded.redactedData!, model },
    headerEventId: header.id
  };
}
