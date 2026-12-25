/**
 * History rule 2 (src/session/historyRule.ts), as request assembly applies it. Shared by the send and derive paths
 * through `resolveRequestSources`, so a request and its later re-derivation skip and sign exactly the same rows.
 */
import type { EvidenceEvent } from "../../types.js";
import { extractEnvelope } from "../../session/sessionTypes.js";
import { answerWriters } from "../../session/answerWriters.js";
import { failedRequestBlocks } from "../../session/historyRule.js";
import { readOpenAIItem } from "../../session/openaiItemMeta.js";
import { readRecordedAnthropicThinking } from "../../session/anthropicThinkingMeta.js";
import { sha256Hex } from "../../utils/hash.js";
import { DEEPSEEK_CHAT_ID } from "../providers/deepseekContract.js";
import { OPENAI_CHAT_ENCODER_ID } from "./openaiChatEncoder.js";
import type { ReplayedAnthropicThinking } from "./requestSpec.js";

const ANTHROPIC_ENCODER = "anthropic-messages";

interface HistoryRuleTwo {
  /** Blocks recorded by a failed request, and whether the loop asked it again (HP-54). */
  readonly failed: ReadonlyMap<string, boolean>;
  /** Maps each recorded block to its originating request header. */
  readonly openaiBlocks: ReadonlyMap<string, string>;
  readonly anthropicBlocks: ReadonlyMap<string, string>;
  /** Thoughts that this chat took along from the chat it was copied from, and the provider whose model had them, when known. */
  readonly copiedThoughts: ReadonlyMap<string, string | undefined>;
  /** The turn of the request being built: the cutoff row's turn. */
  readonly turn: number | null;
}

function metaOf(row: EvidenceEvent | undefined): Record<string, unknown> {
  try { return row === undefined ? {} : JSON.parse(row.meta_json) as Record<string, unknown>; } catch { return {}; }
}

export function historyRuleTwo(prefix: readonly EvidenceEvent[]): HistoryRuleTwo {
  const byId = new Map(prefix.map(row => [row.id, row] as const));
  const openaiBlocks = new Map<string, string>();
  const anthropicBlocks = new Map<string, string>();
  for (const row of prefix) {
    if (row.event_type !== "request/response" && row.event_type !== "request/failure") continue;
    const meta = metaOf(row), headerId = meta.headerEventId;
    if (typeof headerId !== "string" || !Array.isArray(meta.blocks)) continue;
    const encoder = metaOf(byId.get(headerId)).encoderId;
    const blocks = encoder === ANTHROPIC_ENCODER ? anthropicBlocks : encoder === "openai-responses" ? openaiBlocks : null;
    if (!blocks) continue;
    for (const block of meta.blocks as { eventId?: unknown }[]) if (typeof block?.eventId === "string") blocks.set(block.eventId, headerId);
  }
  const copied = prefix.flatMap(row => {
    const meta = row.event_type === "audit" && row.meta_json.includes("copiedThought") ? metaOf(row) : {};
    return meta.copiedThought === true && typeof meta.copiedEventId === "string" ? [meta.copiedEventId] : [];
  });
  const writers = copied.length ? answerWriters(prefix) : undefined;
  const copiedThoughts = new Map(copied.map(id => [id, writers?.get(id)?.provider] as const));
  const cutoff = prefix[prefix.length - 1];
  return { failed: failedRequestBlocks(prefix), anthropicBlocks, openaiBlocks, copiedThoughts, turn: cutoff === undefined ? null : extractEnvelope(cutoff.meta_json)?.turn ?? null };
}

/**
 * Thinking that no later request takes along, under every rule: what a Chat Completions server sent, because this
 * language has no place for it, and DeepSeek's in a request without tools. DeepSeek says that it need not come back then.
 * Before this such a request was refused, so no recorded one holds these rows.
 */
export function leftOutThoughts(prefix: readonly EvidenceEvent[], input: { readonly encoderId?: string; readonly toolSchemaEventId: string | null }): ReadonlySet<string> {
  const stays = new Set<unknown>([OPENAI_CHAT_ENCODER_ID, ...(input.encoderId === DEEPSEEK_CHAT_ID && input.toolSchemaEventId === null ? [DEEPSEEK_CHAT_ID] : [])]);
  const headers = new Set(prefix.filter(row => row.event_type === "request/header" && stays.has(metaOf(row).encoderId)).map(row => row.id));
  if (headers.size === 0) return new Set();
  return new Set(prefix.filter(row => row.event_type === "request/response" || row.event_type === "request/failure").flatMap(row => {
    const { headerEventId, blocks } = metaOf(row);
    return headers.has(String(headerEventId)) && Array.isArray(blocks) ? (blocks as { eventId?: unknown }[]).flatMap(({ eventId }) => typeof eventId === "string" ? [eventId] : []) : [];
  }));
}

/**
 * Whether rule 2 keeps this row out of the request: a partial reply the loop asked again (HP-54), a tool call recorded
 * by any failed request (it never ran, so it has no result and would go out as a dangling tool_use, which providers
 * refuse), an Anthropic or Responses thinking block from an earlier turn, or a copied thought of anybody but `thoughtsOf`,
 * the provider that takes whole thoughts of earlier answers back.
 */
export function skippedByRuleTwo(rule: HistoryRuleTwo, row: EvidenceEvent, kind: string, thoughtsOf: string | null): boolean {
  const failed = rule.failed.get(row.id);
  if (failed === true || (failed === false && kind === "tool_use")) return true;
  if (kind === "thinking" && rule.copiedThoughts.has(row.id)) return rule.copiedThoughts.get(row.id) !== thoughtsOf;
  if (kind !== "thinking" || (!rule.anthropicBlocks.has(row.id) && !rule.openaiBlocks.has(row.id))) return false;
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

export function replayedOpenAIItem(rule: HistoryRuleTwo, row: EvidenceEvent, role: string, kind: string,
  digest: string, bytes: Buffer, events: readonly EvidenceEvent[]):
  { readonly openai: import("../../session/openaiItemMeta.js").OpenAIItemMeta & { readonly model: string }; readonly headerEventId: string }
  | { readonly error: string } | null {
  const raw = metaOf(row).openai;
  if (raw === undefined) return null;
  const recorded = readOpenAIItem(raw, kind, bytes.length === 0);
  const header = events.find(event => event.id === recorded?.headerEventId);
  const model = metaOf(header).model;
  if (!recorded || row.event_type !== "assistant/block" || role !== "assistant" || sha256Hex(bytes) !== row.payload_sha256
      || digest !== row.payload_sha256 || rule.openaiBlocks.get(row.id) !== recorded.headerEventId || !header
      || header.event_type !== "request/header" || events.indexOf(header) >= events.indexOf(row) || typeof model !== "string")
    return { error: "OpenAI item does not match its recorded answer and request." };
  const { headerEventId, ...item } = recorded;
  return { openai: { ...item, model }, headerEventId };
}
