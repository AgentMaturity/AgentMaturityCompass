/** OpenAI Responses SSE. Signed user image input; output remains text/function
 * tools and opaque reasoning. Media output is refused.
 * Wire references (retrieved 2026-09-08):
 * https://developers.openai.com/api/docs/guides/streaming-responses
 * https://developers.openai.com/api/docs/guides/function-calling
 * https://github.com/openai/openai-node/blob/master/src/resources/responses/responses.ts
 */
import type { WebReply } from "../web/claudeSearch.js";
import { openaiSources } from "../web/openaiSearch.js";
import { reasoningItem } from "../../session/openaiItemMeta.js";
import { parseProviderFrame } from "../../utils/json.js";
import { aiWords, planFailure } from "../aiFailures.js";
import { LLM_FAILURE_CODE, LlmError, parseProviderRetryAfterMs } from "../llmFailure.js";
import { speedOf } from "./fastWays.js";
import { toolCallId, type StreamChunk, type StreamTokenUsage } from "../streamChunk.js";
import type { LlmAdapter } from "../adapter/adapterTypes.js";
import { OPENAI_RESPONSES_REASONING_CAPABILITIES } from "../adapter/providerCapabilities.js";
import { sseEvents } from "../adapter/sse.js";
import type { HttpResponse } from "../adapter/transport.js";
import { OPENAI_RESPONSES_ENCODER_ID } from "../request/openaiResponsesEncoder.js";
import { openaiAdapter } from "./openaiAdapter.js";
export const OPENAI_RESPONSES_ADAPTER_ID = "openai-responses";
function object(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
}
function fail(detail: string): never { throw new LlmError(`openai-responses stream: ${detail}`, LLM_FAILURE_CODE.TRANSPORT); }
function integer(value: unknown, label: string): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) return fail(`invalid ${label}`);
  return value;
}
function string(value: unknown, label: string, nonempty = false): string {
  if (typeof value !== "string" || (nonempty && value.length === 0)) return fail(`invalid ${label}`);
  return value;
}
function assertRepresentableItem(value: Record<string, unknown>): void {
  if ((value.phase != null && (value.type !== "message" || (value.phase !== "commentary" && value.phase !== "final_answer"))) || value.async === true || value.namespace != null
      || (value.caller != null && object(value.caller)?.type !== "direct")) {
    throw new LlmError("openai-responses item requires phase, namespace or asynchronous caller replay that AMC cannot preserve", LLM_FAILURE_CODE.INVALID_REQUEST);
  }
}
export function responseUsage(value: unknown): StreamTokenUsage | null {
  if (value === null || value === undefined) return null;
  const u = object(value); if (!u) return fail("invalid usage");
  const input = integer(u.input_tokens, "input token count"), output = integer(u.output_tokens, "output token count");
  const details = object(u.input_tokens_details), outputDetails = object(u.output_tokens_details);
  const cached = details?.cached_tokens === undefined ? undefined : integer(details.cached_tokens, "cache read count");
  const written = details?.cache_write_tokens === undefined ? undefined : integer(details.cache_write_tokens, "cache write count");
  const reasoning = outputDetails?.reasoning_tokens === undefined ? undefined : integer(outputDetails.reasoning_tokens, "reasoning count");
  if ((cached ?? 0) + (written ?? 0) > input || (reasoning ?? 0) > output) return fail("usage breakdown exceeds reported total");
  if (u.total_tokens !== undefined && integer(u.total_tokens, "total token count") !== input + output) return fail("inconsistent total token count");
  return { inputTokens: input - (cached ?? 0) - (written ?? 0), outputTokens: output,
    ...(cached === undefined ? {} : { cacheReadTokens: cached }),
    ...(written === undefined ? {} : { cacheWriteTokens: written }),
    ...(reasoning === undefined ? {} : { reasoningTokens: reasoning }) };
}
interface TextPart { index: number; text: string; textDone: boolean; closed: boolean }
interface Item {
  id: string; outputIndex: number; type: "message" | "function_call" | "reasoning" | "web_search_call"; closed: boolean;
  phase?: "commentary" | "final_answer"; snapshot?: string;
  parts: Map<number, TextPart>; callId: string; name: string; arguments: string; argumentsDone: boolean; blockIndex: number;
}
export async function* decodeResponses(response: HttpResponse, plan = false, web?: WebReply): AsyncIterable<StreamChunk> {
  const done = new Map<number, Record<string, unknown>>();
  const streamedFailure = (code: unknown) => {
    const delay = parseProviderRetryAfterMs(response.headers["retry-after"], Date.now());
    return { ...planFailure(0, code), ...(delay === undefined ? {} : { providerRetryAfterMs: delay, providerDelayHeader: "retry-after" }) };
  };
  const items = new Map<number, Item>(); const itemIds = new Set<string>(); const callIds = new Set<string>();
  let nextBlock = 0, sequence = -1, responseId: string | null = null;
  function itemFor(frame: Record<string, unknown>, expected?: Item["type"]): Item {
    const item = items.get(integer(frame.output_index, "output index"));
    if (!item || item.closed || (expected !== undefined && item.type !== expected)) return fail("event references an unknown, closed or incompatible output item");
    if (frame.item_id !== undefined && frame.item_id !== item.id) return fail("event item ID disagrees with output index");
    return item;
  }
  function partFor(frame: Record<string, unknown>): TextPart {
    const part = itemFor(frame, "message").parts.get(integer(frame.content_index, "content index"));
    if (!part || part.closed) return fail("event references an unknown or closed text part");
    return part;
  }
  function assertSnapshot(item: Item, raw: unknown): void {
    const value = object(raw);
    if (!value || value.id !== item.id || value.type !== item.type) return fail("output item snapshot identity mismatch");
    assertRepresentableItem(value);
    if (web && !item.closed) done.set(item.outputIndex, value);
    if (item.type === "web_search_call") {
      if (!web || !["completed", "failed", "incomplete"].includes(String(value.status))) return fail("invalid search result");
      return;
    }
    if (item.type === "reasoning") {
      const snapshot = JSON.stringify(value);
      if (item.snapshot !== undefined && item.snapshot !== snapshot) return fail("reasoning snapshot changed");
      item.snapshot = snapshot;
      return;
    }
    if (!item.closed && !item.phase && (value.phase === "commentary" || value.phase === "final_answer")) item.phase = value.phase;
    if (item.phase !== (value.phase ?? undefined)) return fail("message phase changed");
    if (!["completed", "incomplete"].includes(String(value.status))) return fail("closed output item has no terminal status");
    if (item.type === "function_call") {
      if (value.status !== "completed") return fail("incomplete function call cannot be executed");
      if (value.call_id !== item.callId || value.name !== item.name || value.arguments !== item.arguments) return fail("function call snapshot disagrees with streamed arguments or identity");
    } else {
      if (value.role !== "assistant" || !Array.isArray(value.content) || value.content.length !== item.parts.size) return fail("message snapshot disagrees with content parts");
      value.content.forEach((rawPart, index) => {
        const part = object(rawPart), known = item.parts.get(index);
        if (!part || part.type !== "output_text" || !known || part.text !== known.text) return fail("message text snapshot mismatch");
        if (!web && Array.isArray(part.annotations) && part.annotations.length) return fail("output annotations are unsupported");
      });
    }
  }
  for await (const event of sseEvents(response.body)) {
    let parsed: unknown; try { parsed = parseProviderFrame(event.data, response.strictFrames === true); } catch { return fail("event is not JSON"); }
    const frame = object(parsed); if (!frame) return fail("event is not an object");
    const model = object(frame.response)?.model;
    if (model !== undefined) response.reportModel?.(model);
    const type = string(frame.type, "event type", true);
    if (event.event !== null && event.event !== type) return fail("SSE and JSON event types disagree");
    if (frame.sequence_number !== undefined) {
      const current = integer(frame.sequence_number, "sequence number");
      if (current <= sequence) return fail("duplicate or out-of-order sequence number"); sequence = current;
    }
    if (frame.response_id !== undefined && responseId !== null && frame.response_id !== responseId) return fail("response ID changed mid-stream");
    if (["response.created", "response.in_progress", "response.queued"].includes(type)) {
      const value = object(frame.response); const id = string(value?.id, "response ID", true);
      if (responseId !== null && responseId !== id) return fail("response ID changed mid-stream"); responseId = id;
      continue;
    }
    if (type === "response.output_item.added") {
      const outputIndex = integer(frame.output_index, "output index"); const value = object(frame.item);
      if (!value || (value.type !== "message" && value.type !== "function_call" && value.type !== "reasoning" && !(web && value.type === "web_search_call"))) {
        throw new LlmError("openai-responses emitted unsupported media or hosted-tool output", LLM_FAILURE_CODE.INVALID_REQUEST);
      }
      if ((web || plan) && value.type === "function_call") return fail("tools are unavailable for this chat");
      const id = string(value.id, "item ID", true);
      assertRepresentableItem(value);
      if (items.has(outputIndex) || itemIds.has(id)) return fail("duplicate output item"); itemIds.add(id);
      const item: Item = { id, outputIndex, type: value.type, closed: false, parts: new Map(), callId: "", name: "", arguments: "", argumentsDone: false, blockIndex: -1 };
      items.set(outputIndex, item);
      if (item.type === "web_search_call") continue;
      if (item.type === "reasoning") {
        item.blockIndex = nextBlock++;
        yield { type: "block-start", index: item.blockIndex, blockKind: "thinking" };
      } else if (item.type === "message") {
        if (value.phase === "commentary" || value.phase === "final_answer") item.phase = value.phase;
        if (value.role !== "assistant" || !Array.isArray(value.content) || value.content.length !== 0) return fail("message must open as an empty assistant item");
      } else {
        item.callId = string(value.call_id, "function call ID", true); item.name = string(value.name, "function name", true);
        if (callIds.has(item.callId)) return fail("duplicate function call ID"); callIds.add(item.callId);
        item.arguments = string(value.arguments, "function arguments"); item.blockIndex = nextBlock++;
        yield { type: "block-start", index: item.blockIndex, blockKind: "tool_use" };
        yield { type: "tool-call-delta", index: item.blockIndex, id: toolCallId(item.callId), name: item.name, argumentsDelta: item.arguments };
      }
      continue;
    }
    if (/^response\.reasoning_(?:summary_part\.(?:added|done)|(?:summary_)?text\.(?:delta|done))$/.test(type)) {
      itemFor(frame, "reasoning");
      if (type.includes("summary")) integer(frame.summary_index, "summary index");
      else integer(frame.content_index, "reasoning index");
      if (type.includes("_part.")) {
        const part = object(frame.part);
        if (part?.type !== "summary_text") return fail("invalid reasoning summary");
        string(part.text, "reasoning summary");
      } else string(type.endsWith(".delta") ? frame.delta : frame.text, "reasoning text");
      continue;
    }
    if (web && ["response.web_search_call.in_progress", "response.web_search_call.searching",
      "response.web_search_call.completed", "response.output_text.annotation.added"].includes(type)) continue;
    if (type === "response.content_part.added") {
      const item = itemFor(frame, "message"), index = integer(frame.content_index, "content index"), part = object(frame.part);
      // R2: the provider's own refusal part ends the response as a REFUSAL failed finish (usage, sent at the end, is not waited for).
      if (part?.type === "refusal") { yield { type: "finish", reason: { kind: "error", failure: { code: LLM_FAILURE_CODE.REFUSAL, message: "OpenAI Responses refused the request (refusal content part)" } } }; return; }
      if (!part || part.type !== "output_text" || part.text !== "" || item.parts.has(index)) return fail("unsupported or duplicate content part");
      const state: TextPart = { index: nextBlock++, text: "", textDone: false, closed: false }; item.parts.set(index, state);
      yield { type: "block-start", index: state.index, blockKind: "text" }; continue;
    }
    if (type === "response.output_text.delta") {
      const part = partFor(frame); if (part.textDone) return fail("text delta follows completed text");
      if (Array.isArray(frame.logprobs) && frame.logprobs.length) return fail("output logprobs are unsupported");
      const delta = string(frame.delta, "text delta"); part.text += delta;
      yield { type: "text-delta", index: part.index, text: delta }; continue;
    }
    if (type === "response.output_text.done") {
      const part = partFor(frame);
      if (part.textDone || string(frame.text, "completed text") !== part.text) return fail("completed text disagrees with deltas");
      part.textDone = true; continue;
    }
    if (type === "response.content_part.done") {
      const part = partFor(frame), value = object(frame.part);
      if (!part.textDone || !value || value.type !== "output_text" || value.text !== part.text) return fail("content part closed before matching text completion");
      if (!web && Array.isArray(value.annotations) && value.annotations.length) return fail("output annotations are unsupported");
      part.closed = true;
      continue;
    }
    if (type === "response.function_call_arguments.delta") {
      const item = itemFor(frame, "function_call"); if (item.argumentsDone) return fail("arguments delta follows completion");
      const delta = string(frame.delta, "arguments delta"); item.arguments += delta;
      yield { type: "tool-call-delta", index: item.blockIndex, id: toolCallId(item.callId), argumentsDelta: delta }; continue;
    }
    if (type === "response.function_call_arguments.done") {
      const item = itemFor(frame, "function_call");
      if (item.argumentsDone || string(frame.arguments, "completed arguments") !== item.arguments) return fail("completed arguments disagree with deltas");
      item.argumentsDone = true; continue;
    }
    if (type === "response.output_item.done") {
      const item = itemFor(frame); assertSnapshot(item, frame.item);
      if (item.type === "function_call") {
        if (!item.argumentsDone) return fail("function item closed before arguments completion");
        yield { type: "block-end", index: item.blockIndex, block: { kind: "tool_use", id: toolCallId(item.callId), name: item.name, arguments: item.arguments } };
      } else if (item.type === "reasoning") {
        const raw = item.snapshot!;
        yield { type: "block-end", index: item.blockIndex, block: { kind: "thinking", text: "",
          ...(reasoningItem(raw) ? { openai: { version: 1, item: raw } } : {}) } };
      } else {
        for (const part of item.parts.values()) {
          if (!part.closed) return fail("message closed with unfinished content");
          yield { type: "block-end", index: part.index, block: { kind: "text", text: part.text,
            ...(item.phase ? { openai: { version: 1, phase: item.phase } } : {}) } };
        }
      }
      item.closed = true; continue;
    }
    if (["response.completed", "response.incomplete", "response.failed"].includes(type)) {
      const value = object(frame.response); if (!value) return fail("terminal event has no response");
      string(value.id, "terminal response ID", true);
      if (responseId !== null && value.id !== responseId) return fail("terminal response identity mismatch");
      const reported = responseUsage(value.usage); if (reported !== null) yield { type: "usage", usage: { ...reported, ...speedOf(value.service_tier) } };
      if (type === "response.failed") {
        if (plan) {
          yield { type: "finish", reason: { kind: "error", failure: streamedFailure(object(value.error)?.code) } };
          return;
        }
        yield { type: "finish", reason: { kind: "error", failure: { code: LLM_FAILURE_CODE.SERVER,
          message: typeof object(value.error)?.message === "string" ? String(object(value.error)?.message) : "OpenAI Responses failed" } } }; return;
      }
      const incomplete = type === "response.incomplete";
      if (incomplete && plan && object(value.incomplete_details)?.reason !== "content_filter") return fail("unfinished ChatGPT answer");
      if (incomplete && object(value.incomplete_details)?.reason === "max_output_tokens" &&
          [...items.values()].some(item => item.type === "reasoning") && ![...items.values()].some(item => item.parts.size)) {
        yield { type: "finish", reason: { kind: "error", failure: { code: "INVALID_REQUEST", message: aiWords({ code: "THINKING_LIMIT" }, false) } } };
        return;
      }
      const allClosed = [...items.values()].every(item => item.closed);
      if (incomplete && (object(value.incomplete_details)?.reason !== "max_output_tokens" || !allClosed || callIds.size > 0)) {
        // HL-49: the response's own incomplete reason content_filter is a refusal.
        const filtered = object(value.incomplete_details)?.reason === "content_filter";
        yield { type: "finish", reason: { kind: "error", failure: { code: filtered ? LLM_FAILURE_CODE.REFUSAL : LLM_FAILURE_CODE.INVALID_REQUEST,
          message: "OpenAI Responses ended incomplete; partial output is not a completed tool call or answer" } } }; return;
      }
      if (value.status !== (incomplete ? "incomplete" : "completed") || !allClosed || !Array.isArray(value.output) || value.output.length !== items.size) return fail("terminal output is incomplete or disagrees with streamed items");
      value.output.forEach((output, index) => {
        const item = items.get(index); if (!item) return fail("terminal output index missing"); assertSnapshot(item, output);
        if (!incomplete && item.type !== "web_search_call" && !(item.type === "reasoning" && object(output)?.status === undefined) && object(output)?.status !== "completed") return fail("completed response contains an incomplete output item");
      });
      if (web) openaiSources(web, value, done);
      // Missing usage stays missing: the shared grammar rejects this successful
      // finish with AMC_LLM_STREAM_USAGE_MISSING rather than inventing zeros.
      yield { type: "finish", reason: { kind: incomplete ? "max_tokens" : callIds.size > 0 ? "tool_calls" : "stop" } }; return;
    }
    if (type === "error") {
      if (plan) {
        yield { type: "finish", reason: { kind: "error", failure: streamedFailure(frame.code ?? object(frame.error)?.code) } };
        return;
      }
      yield { type: "finish", reason: { kind: "error", failure: { code: LLM_FAILURE_CODE.SERVER,
        message: typeof frame.message === "string" ? frame.message : "OpenAI Responses stream error" } } }; return;
    }
    // Only lifecycle events above are intentionally ignored. Unrecognized
    // content cannot disappear from an apparently successful signed response.
    return fail("unsupported event type");
  }
  return fail("connection ended before a terminal response event");
}
/** OpenAI names the field of the request that it does not take. Its own words stay out. */
function refusesSummary(body: string): boolean {
  try { return object(object(JSON.parse(body))?.error)?.param === "reasoning.summary"; } catch { return false; }
}
export const openaiResponsesAdapter: LlmAdapter = {
  // 4: an incomplete content_filter reply and a refusal part end as REFUSAL (HL-49).
  id: OPENAI_RESPONSES_ADAPTER_ID, version: 5, encoderId: OPENAI_RESPONSES_ENCODER_ID, encoderVersion: 5,
  capabilities: OPENAI_RESPONSES_REASONING_CAPABILITIES,
  envelope(input) {
    return { url: `${input.baseUrl}/v1/responses`, method: "POST", headers: { ...input.extraHeaders,
      "content-type": "application/json", accept: "text/event-stream",
      ...(input.credential === null ? {} : { authorization: `Bearer ${input.credential}` }) },
      body: input.body, ...(input.signal === undefined ? {} : { signal: input.signal }) };
  },
  decode: decodeResponses,
  describeFailure: input => {
    const hint = openaiAdapter.describeFailure?.(input) ?? {};
    return input.status === 400 && refusesSummary(input.bodyText) ? { ...hint, code: LLM_FAILURE_CODE.INVALID_REQUEST, message: aiWords({ code: "SUMMARY_REFUSED" }, false) } : hint;
  }
};
