import { parseProviderFrame } from "../../utils/json.js";
import { containsCredential } from "../adapter/credentialGuard.js";
import { sseEvents } from "../adapter/sse.js";
import { LlmError } from "../llmFailure.js";
import { continuationSchema, type Continuation } from "./webLimits.js";

export type Json = Record<string, unknown>;
export function object(value: unknown): Json {
  if (!value || typeof value !== "object" || Array.isArray(value)) return broken();
  return value as Json;
}
export function broken(): never {
  throw new LlmError("The AI company sent an incomplete web answer. Try again or choose Only this chat.", "TRANSPORT");
}
export function count(value: unknown): number {
  if (!Number.isSafeInteger(value) || Number(value) < 0) return broken();
  return Number(value);
}
export function frameBytes(frame: Json): Buffer {
  return Buffer.from("data: " + JSON.stringify(frame) + "\n\n");
}
async function* frames(body: AsyncIterable<Uint8Array>): AsyncGenerator<Json> {
  for await (const event of sseEvents(body)) {
    const frame = object(parseProviderFrame(event.data, true));
    if (typeof frame.type !== "string" || (event.event && event.event !== frame.type)) return broken();
    yield frame;
  }
}

interface Source {
  readonly page: Json;
  readonly citation?: { block: number; start: number; end: number };
}
export interface WebReply {
  /** The most searches that the request allowed. */
  readonly limit: number;
  sources: Source[];
  failed: boolean;
  searched?: boolean;
  searches?: number;
  continuation?: Continuation;
  paused?: boolean;
}

/** Keep hosted calls out of the native tool stream. The ordinary decoder still checks text, signatures, stops and usage. */
export async function* claudeSearch(body: AsyncIterable<Uint8Array>, reply: WebReply, prior?: Continuation, secret: string | null = null): AsyncGenerator<Uint8Array> {
  const blocks: Json[] = [], calls = new Set<string>();
  const limit = reply.limit;
  let open: Json | undefined, partial = "", visible = 0, textBlock = 0, paused = false, attempts = 0;
  for (const block of prior?.blocks ?? []) {
    if (block.type === "server_tool_use" && typeof block.id === "string") calls.add(block.id);
    if (block.type === "web_search_tool_result") {
      if (typeof block.tool_use_id === "string") calls.delete(block.tool_use_id);
      reply.searched = true;
      if (Array.isArray(block.content)) for (const page of block.content) reply.sources.push({ page: object(page) });
      else reply.failed = true;
    }
    if (block.type === "text") {
      if (Array.isArray(block.citations)) for (const raw of block.citations) {
        const page = object(raw);
        if (page.type === "web_search_result_location")
          reply.sources.push({ page, citation: { block: textBlock, start: 0, end: Array.from(String(block.text)).length } });
      }
      textBlock++;
    }
  }
  for await (const frame of frames(body)) {
    const type = frame.type;
    if (type === "content_block_start") {
      if (open || frame.index !== blocks.length || blocks.length >= 256) return broken();
      open = { ...object(frame.content_block) };
      partial = "";
      if (open.type === "server_tool_use") {
        if (open.name !== "web_search" || typeof open.id !== "string" || !open.id || calls.has(open.id) || ++attempts > limit) return broken();
        reply.searched = true;
        calls.add(open.id);
      } else if (open.type === "web_search_tool_result") {
        if (typeof open.tool_use_id !== "string" || !calls.delete(open.tool_use_id)) return broken();
        if (Array.isArray(open.content)) {
          for (const raw of open.content) {
            const page = object(raw);
            if (page.type !== "web_search_result") return broken();
            reply.sources.push({ page });
          }
        } else if (object(open.content).type === "web_search_tool_result_error") reply.failed = true;
        else return broken();
      } else if (!["text", "thinking", "redacted_thinking"].includes(String(open.type))) return broken();
    }
    if (type === "content_block_start" || type === "content_block_delta" || type === "content_block_stop") {
      if (!open || frame.index !== blocks.length) return broken();
      const hidden = open.type === "server_tool_use" || open.type === "web_search_tool_result";
      if (!hidden) yield frameBytes({ ...frame, index: visible });
      if (type === "content_block_delta") {
        const delta = object(frame.delta);
        if (delta.type === "input_json_delta" && open.type === "server_tool_use" && typeof delta.partial_json === "string")
          partial += delta.partial_json;
        else if (delta.type === "citations_delta" && open.type === "text")
          open.citations = [...(Array.isArray(open.citations) ? open.citations : []), object(delta.citation)];
        else if (delta.type === "text_delta" && open.type === "text" && typeof delta.text === "string") open.text = String(open.text ?? "") + delta.text;
        else if (delta.type === "thinking_delta" && open.type === "thinking" && typeof delta.thinking === "string") open.thinking = String(open.thinking ?? "") + delta.thinking;
        else if (delta.type === "signature_delta" && open.type === "thinking" && typeof delta.signature === "string") open.signature = String(open.signature ?? "") + delta.signature;
        else return broken();
      } else if (type === "content_block_stop") {
        if (partial) open.input = object(parseProviderFrame(partial, true));
        if (open.type === "text") {
          const end = Array.from(String(open.text ?? "")).length;
          if (Array.isArray(open.citations)) for (const raw of open.citations) {
            const page = object(raw);
            if (page.type === "web_search_result_location") reply.sources.push({ page, citation: { block: textBlock, start: 0, end } });
          }
          textBlock++;
        }
        blocks.push(open);
        if (!hidden) visible++;
        open = undefined;
      }
      continue;
    }
    if (type === "message_delta") {
      const delta = object(frame.delta);
      const usage = object(frame.usage ?? {});
      if (usage.server_tool_use !== undefined) {
        const total = object(usage.server_tool_use).web_search_requests;
        if (total !== undefined) reply.searches = count(total);
      }
      if (delta.stop_reason === "tool_use") return broken();
      if (delta.stop_reason === "pause_turn") {
        paused = true;
        // Never mark an exhausted pause as a complete answer.
        yield frameBytes({ ...frame, delta: { ...delta, stop_reason: "max_tokens" } });
        continue;
      }
    }
    if (type === "message_stop") {
      if (open || (calls.size && !paused) || (reply.searches ?? 0) > limit) return broken();
      if (paused) {
        reply.paused = true;
        const remaining = limit - Math.max(attempts, reply.searches ?? limit);
        const next = { counted: (prior?.counted ?? 0) + (reply.searches ?? limit), attempt: (prior?.attempt ?? 0) + 1, remaining, blocks: [...(prior?.blocks ?? []), ...blocks] };
        // A continuation is a new signed request. Don't commit a partial copy, oversized header or a page excerpt.
        const encoded = JSON.stringify(next);
        if (next.attempt <= 2 && remaining > 0 && next.blocks.length <= 256 && next.blocks.length
            && Buffer.byteLength(encoded) <= 128 * 1024 && !containsCredential(encoded, secret) && !encoded.includes('"cited_text"'))
          reply.continuation = continuationSchema.parse(next);
      }
    }
    yield frameBytes(frame);
  }
}
