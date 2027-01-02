/**
 * `anthropic-messages@2` — Anthropic's Messages API as AMC stream chunks.
 *
 * TRANSLATION ONLY. This file turns one wire format into {@link StreamChunk}s
 * and builds a URL and headers around bytes it did not produce. It assembles
 * nothing (the shared `BlockAssembler` does), decides nothing about retries (a
 * policy does), and never reads a credential from anywhere but its argument.
 *
 * THREE PLACES THE WIRE FORMAT AND AMC's PROTOCOL DISAGREE, and how each is
 * reconciled:
 *
 *  1. `content_block_stop` carries no content, while AMC's `block-end` carries
 *     the assembled block. So the adapter accumulates each open block's deltas
 *     and emits the finished block at stop. This duplicates a little of the
 *     assembler's work on purpose: `block-end` exists precisely so that no
 *     consumer downstream ever has to re-derive a block from deltas, and the
 *     one place that must is the one that saw the wire format.
 *
 *  2. Usage arrives in TWO frames — input counts on `message_start`, output
 *     counts on `message_delta`. AMC's grammar allows exactly one `usage` chunk
 *     and requires it before a successful finish. Counts in message_delta are
 *     cumulative, so accumulate every update and emit once at message_stop.
 *     If the stream fails first, emit its latest known counts on failure.
 *     Explicit start counts are retained only as a lower bound on failure.
 *
 *  3. Anthropic reports cached input SEPARATELY from `input_tokens`, which is
 *     exactly AMC's disjoint model, so the counts map across unchanged. No
 *     subtraction, and therefore no place to get a subtraction wrong.
 *
 * AN UNKNOWN `stop_reason` IS AN ERROR, NOT A `stop`. If the provider adds a
 * terminal reason this adapter has never seen, the honest answer is a loud
 * typed failure naming the raw value — not a signed `request/response` row
 * claiming the model finished cleanly. `pause_turn` is deliberately in that
 * bucket today: it means the turn should be continued, AMC has no continuation
 * path yet, and quietly ending the turn would be a behavioural bug wearing a
 * clean stop reason.
 */
import { parseProviderFrame } from "../../utils/json.js";
import { ANTHROPIC_CAPABILITIES } from "../adapter/providerCapabilities.js";
import { LLM_FAILURE_CODE, LlmError } from "../llmFailure.js";
import { toolCallId } from "../streamChunk.js";
import type { ContentBlock, StreamChunk, StreamTokenUsage, SuccessfulFinishKind } from "../streamChunk.js";
import type {
  AdapterEnvelopeInput,
  AdapterFailureHint,
  AdapterFailureInput,
  LlmAdapter
} from "../adapter/adapterTypes.js";
import { sseEvents } from "../adapter/sse.js";
import type { HttpRequest, HttpResponse } from "../adapter/transport.js";
import { ANTHROPIC_MESSAGES_ENCODER_ID } from "../request/anthropicMessagesEncoder.js";
import { speedOf } from "./fastWays.js";

export const ANTHROPIC_ADAPTER_ID = "anthropic-messages";

/** The API version Anthropic requires on every request. Part of the wire shape. */
const ANTHROPIC_VERSION = "2023-06-01";

/** Anthropic error `type` values that map to something other than the HTTP default. */
const ANTHROPIC_ERROR_CODES: Readonly<Record<string, string>> = Object.freeze({
  authentication_error: LLM_FAILURE_CODE.AUTH,
  permission_error: LLM_FAILURE_CODE.AUTH,
  invalid_request_error: LLM_FAILURE_CODE.INVALID_REQUEST,
  rate_limit_error: LLM_FAILURE_CODE.RATE_LIMIT,
  overloaded_error: LLM_FAILURE_CODE.SERVER,
  api_error: LLM_FAILURE_CODE.SERVER,
  timeout_error: LLM_FAILURE_CODE.TIMEOUT
});

/** `stop_reason` values this adapter understands. Anything else fails loudly. */
const STOP_REASONS: Readonly<Record<string, SuccessfulFinishKind>> = Object.freeze({
  end_turn: "stop",
  stop_sequence: "stop",
  tool_use: "tool_calls",
  max_tokens: "max_tokens",
  model_context_window_exceeded: "max_tokens"
});

interface OpenBlock {
  readonly kind: "text" | "thinking" | "tool_use";
  text: string;
  toolCallId: string;
  toolName: string;
  toolArguments: string;
  /** HP-53: a thinking block's `signature`, or a `redacted_thinking` block's `data`, exactly as received. */
  signature: string;
  redactedData: string;
}

function record(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function integer(value: unknown): number | undefined {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}

function text(value: unknown): string {
  return typeof value === "string" ? value : "";
}

/** A wire frame this adapter cannot interpret. Never guessed past. */
function protocolFailure(detail: string): LlmError {
  return new LlmError(`${ANTHROPIC_ADAPTER_ID} stream: ${detail}`, LLM_FAILURE_CODE.TRANSPORT);
}
function reportedInteger(value: unknown): number | undefined {
  if (value === undefined) return undefined;
  const count = integer(value);
  if (count === undefined) throw protocolFailure("reported usage is not a nonnegative integer");
  return count;
}

function parseFrame(data: string, requireUnique: boolean): Record<string, unknown> {
  let parsed: unknown;
  try {
    parsed = parseProviderFrame(data, requireUnique);
  } catch {
    throw protocolFailure("received an event whose data is not JSON");
  }
  const frame = record(parsed);
  if (frame === null) throw protocolFailure("received an event whose data is not an object");
  return frame;
}

/** Build the block a `content_block_stop` closes, from what the deltas carried. */
function closeBlock(open: OpenBlock, index: number): ContentBlock {
  switch (open.kind) {
    case "text":
      return { kind: "text", text: open.text };
    case "thinking":
      // HP-53: the opaque field goes with the block, unchanged; a block with neither is recorded without one.
      return open.redactedData.length > 0 ? { kind: "thinking", text: "", anthropic: { version: 1, redactedData: open.redactedData } }
        : open.signature.length > 0 ? { kind: "thinking", text: open.text, anthropic: { version: 1, signature: open.signature } }
        : { kind: "thinking", text: open.text };
    case "tool_use":
      if (open.toolCallId.length === 0) {
        throw protocolFailure(`tool_use block ${index} closed without a call id`);
      }
      return {
        kind: "tool_use",
        id: toolCallId(open.toolCallId),
        name: open.toolName,
        arguments: open.toolArguments
      };
  }
}

/** Accumulated usage as one chunk. Absent counts stay absent — never a made-up 0. */
function usageChunk(counts: {
  input: number | undefined;
  output: number | undefined;
  cacheRead: number | undefined;
  cacheWrite: number | undefined;
  thinking: number | undefined;
  speed: unknown;
}): StreamChunk | null {
  if (counts.input === undefined || counts.output === undefined) return null;
  const usage: StreamTokenUsage = {
    inputTokens: counts.input,
    outputTokens: counts.output,
    ...(counts.cacheRead === undefined ? {} : { cacheReadTokens: counts.cacheRead }),
    ...(counts.cacheWrite === undefined ? {} : { cacheWriteTokens: counts.cacheWrite }),
    // A part of the output count. One that is larger than the whole cannot be right, so it stays out.
    ...(counts.thinking === undefined || counts.thinking > counts.output ? {} : { reasoningTokens: counts.thinking }),
    ...speedOf(counts.speed)
  };
  return { type: "usage", usage };
}

async function* decodeAnthropic(response: HttpResponse): AsyncIterable<StreamChunk> {
  const open = new Map<number, OpenBlock>();
  const counts = {
    input: undefined as number | undefined,
    output: undefined as number | undefined,
    cacheRead: undefined as number | undefined,
    cacheWrite: undefined as number | undefined,
    thinking: undefined as number | undefined, // only the last message_delta has it
    speed: undefined as unknown
  };
  let stopReason: string | null = null;
  let terminated = false, usagePublished = false;
  let prefixOutput: number | undefined;
  function* failureUsage(): Generator<StreamChunk> {
    // message_start may explicitly report a lower bound, including zero. It
    // cannot admit success without terminal output usage, but remains evidence
    // on a failed stream. An absent prefix count stays unknown.
    const reported = usageChunk({ ...counts, output: counts.output ?? prefixOutput });
    if (!usagePublished && reported !== null) { usagePublished = true; yield reported; }
  }

  try {
  for await (const event of sseEvents(response.body)) {
    if (event.event === "ping") continue;
    const frame = parseFrame(event.data, response.strictFrames === true);
    const type = typeof frame.type === "string" ? frame.type : (event.event ?? "");

    if (type === "error") {
      yield* failureUsage();
      const error = record(frame.error);
      const errorType = text(error?.type);
      // An in-band error is a TERMINAL FINISH, not a throw: the stream reached a
      // defined end and the failure facts belong on the finish chunk, which is
      // the same shape a thrown failure produces for the durable writer.
      yield {
        type: "finish",
        reason: {
          kind: "error",
          failure: {
            message: text(error?.message) || `anthropic reported ${errorType || "an error"}`,
            code: ANTHROPIC_ERROR_CODES[errorType] ?? LLM_FAILURE_CODE.UNKNOWN
          }
        }
      };
      terminated = true;
      return;
    }

    if (type === "message_start") {
      const model = record(frame.message)?.model;
      if (model !== undefined) response.reportModel?.(model);
      const usage = record(record(frame.message)?.usage);
      counts.input = reportedInteger(usage?.input_tokens);
      // Start output is a prefix, not the required message_delta output count.
      // It remains separate so it cannot admit successful completion.
      counts.output = undefined;
      prefixOutput = reportedInteger(usage?.output_tokens);
      counts.cacheRead = reportedInteger(usage?.cache_read_input_tokens);
      counts.cacheWrite = reportedInteger(usage?.cache_creation_input_tokens);
      counts.speed = usage?.speed;
      continue;
    }

    if (type === "content_block_start") {
      const index = integer(frame.index);
      const block = record(frame.content_block);
      if (index === undefined || block === null) throw protocolFailure("malformed content_block_start");
      const wireType = text(block.type);
      // A `redacted_thinking` block is a valid thinking-enabled response whose content the provider encrypted. It
      // opens as a thinking block with no text; its `data` is kept on the closed block (HP-53) so it can be sent back
      // unchanged within a tool-use turn. It never becomes thinking text.
      const blockType = wireType === "redacted_thinking" ? "thinking" : wireType;
      if (blockType !== "text" && blockType !== "thinking" && blockType !== "tool_use") {
        // Deterministic for this request and model, so not retried (a malformed frame stays a retryable TRANSPORT failure).
        throw new LlmError(`${ANTHROPIC_ADAPTER_ID} stream: unsupported content block type "${blockType}"`, LLM_FAILURE_CODE.INVALID_REQUEST);
      }
      if (blockType === "tool_use" && text(block.id).length === 0) {
        // Refused rather than synthesized. The id keys the durable `tool/call`
        // row and joins it to its result; an invented one is unique to neither a
        // step nor a session, and the join it breaks is unfixable after signing.
        throw protocolFailure(`tool_use block ${index} opened without a call id`);
      }
      open.set(index, {
        kind: blockType,
        text: blockType === "text" ? text(block.text) : text(block.thinking),
        toolCallId: text(block.id),
        toolName: text(block.name),
        toolArguments: "",
        signature: blockType === "thinking" ? text(block.signature) : "",
        redactedData: wireType === "redacted_thinking" ? text(block.data) : ""
      });
      yield {
        type: "block-start",
        index,
        blockKind: blockType === "text" ? "text" : blockType === "thinking" ? "thinking" : "tool_use"
      };
      const seeded = open.get(index);
      // A `content_block_start` may already carry content (a tool_use's id and
      // name always do). Emitting it as a delta keeps the invariant that a
      // block's content arrives only through deltas.
      if (seeded !== undefined && seeded.kind === "tool_use") {
        yield {
          type: "tool-call-delta",
          index,
          id: toolCallId(seeded.toolCallId),
          ...(seeded.toolName.length > 0 ? { name: seeded.toolName } : {}),
          argumentsDelta: ""
        };
      } else if (seeded !== undefined && seeded.text.length > 0) {
        yield seeded.kind === "text"
          ? { type: "text-delta", index, text: seeded.text }
          : { type: "thinking-delta", index, text: seeded.text };
      }
      continue;
    }

    if (type === "content_block_delta") {
      const index = integer(frame.index);
      const delta = record(frame.delta);
      if (index === undefined || delta === null) throw protocolFailure("malformed content_block_delta");
      const entry = open.get(index);
      if (entry === undefined) throw protocolFailure(`delta for unopened block ${index}`);
      const deltaType = text(delta.type);
      if (deltaType === "text_delta") {
        entry.text += text(delta.text);
        yield { type: "text-delta", index, text: text(delta.text) };
      } else if (deltaType === "thinking_delta") {
        entry.text += text(delta.thinking);
        yield { type: "thinking-delta", index, text: text(delta.thinking) };
      } else if (deltaType === "input_json_delta") {
        entry.toolArguments += text(delta.partial_json);
        yield {
          type: "tool-call-delta",
          index,
          id: toolCallId(entry.toolCallId),
          argumentsDelta: text(delta.partial_json)
        };
      } else if (deltaType === "signature_delta" && entry.kind === "thinking") {
        // HP-53: no model-visible content, so no chunk; kept for the closed block and sent back unchanged.
        entry.signature += text(delta.signature);
      }
      // Any other delta type is skipped deliberately.
      continue;
    }

    if (type === "content_block_stop") {
      const index = integer(frame.index);
      if (index === undefined) throw protocolFailure("malformed content_block_stop");
      const entry = open.get(index);
      if (entry === undefined) throw protocolFailure(`stop for unopened block ${index}`);
      open.delete(index);
      yield { type: "block-end", index, block: closeBlock(entry, index) };
      continue;
    }

    if (type === "message_delta") {
      const delta = record(frame.delta);
      const usage = record(frame.usage);
      stopReason = typeof delta?.stop_reason === "string" ? delta.stop_reason : stopReason;
      // Each reported value replaces the cumulative total; it is never added.
      // A stop_reason does not freeze later usage-only message_delta updates.
      counts.input = reportedInteger(usage?.input_tokens ?? undefined) ?? counts.input;
      counts.output = reportedInteger(usage?.output_tokens) ?? counts.output;
      counts.cacheRead = reportedInteger(usage?.cache_read_input_tokens ?? undefined) ?? counts.cacheRead;
      counts.cacheWrite = reportedInteger(usage?.cache_creation_input_tokens ?? undefined) ?? counts.cacheWrite;
      counts.thinking = reportedInteger(record(usage?.output_tokens_details)?.thinking_tokens ?? undefined) ?? counts.thinking;
      counts.speed = usage?.speed ?? counts.speed;
      continue;
    }

    if (type === "message_stop") {
      if (stopReason === "refusal") {
        // HL-49: the provider refused. A failed finish coded REFUSAL, after the usage it reported, never a clean stop
        // whose text a grader could read as an answer.
        const reported = usageChunk(counts);
        if (!usagePublished && reported !== null) { usagePublished = true; yield reported; }
        yield { type: "finish", reason: { kind: "error", failure: { code: LLM_FAILURE_CODE.REFUSAL, message: `${ANTHROPIC_ADAPTER_ID} stream ended with stop_reason "refusal"` } } };
        terminated = true;
        return;
      }
      const kind = stopReason === null ? undefined : STOP_REASONS[stopReason];
      if (kind === undefined) {
        // Loud rather than "stop": a terminal reason nobody has mapped may well
        // mean the response is incomplete, and a signed clean stop would be a
        // claim AMC cannot support.
        throw new LlmError(
          `${ANTHROPIC_ADAPTER_ID} stream ended with unmapped stop_reason "${stopReason ?? "(absent)"}"`,
          LLM_FAILURE_CODE.UNKNOWN
        );
      }
      const reported = usageChunk(counts);
      if (!usagePublished && reported !== null) { usagePublished = true; yield reported; }
      yield { type: "finish", reason: { kind } };
      terminated = true;
      return;
    }
  }

  } catch (error) { yield* failureUsage(); throw error; }
  if (!terminated) {
    yield* failureUsage();
    // The socket ended before `message_stop`. That is a transport failure — and
    // classifying it as one matters, because a transport failure is retryable
    // while an AMC protocol violation deliberately is not.
    throw protocolFailure("connection ended before message_stop");
  }
}

/** Anthropic's Messages API. */
export const anthropicAdapter: LlmAdapter = {
  capabilities: ANTHROPIC_CAPABILITIES,
  id: ANTHROPIC_ADAPTER_ID,
  // 5: closed thinking blocks carry their signature or redacted data (HP-53). Encoder 6 sends them back in a tool-use turn.
  // 6: stop_reason "refusal" is a failed finish coded REFUSAL (HL-49).
  version: 6,
  encoderId: ANTHROPIC_MESSAGES_ENCODER_ID,
  encoderVersion: 6,

  assertParams(params: Record<string, unknown>): void {
    // `anthropic-messages@1` does not own `stream` — bumping the encoder to take
    // it would change bytes that already-recorded requests reconstruct from — so
    // the caller must supply it, and this is where a caller who did not finds
    // out. The decoder speaks SSE and nothing else; a non-streamed response is
    // simply unreadable to it.
    if (params.stream !== true) {
      throw new LlmError(
        `${ANTHROPIC_ADAPTER_ID} requires params.stream === true; ` +
          `this adapter decodes a server-sent event stream and cannot read a single JSON response`,
        LLM_FAILURE_CODE.INVALID_REQUEST
      );
    }
  },

  envelope(input: AdapterEnvelopeInput): HttpRequest {
    return {
      url: `${input.baseUrl}/v1/messages`,
      method: "POST",
      headers: {
        // Route headers first, so an adapter-owned header cannot be shadowed by
        // a route that set the same name.
        ...input.extraHeaders,
        "content-type": "application/json",
        accept: "text/event-stream",
        "anthropic-version": ANTHROPIC_VERSION,
        ...(input.credential === null ? {} : { "x-api-key": input.credential })
      },
      body: input.body,
      ...(input.signal !== undefined ? { signal: input.signal } : {})
    };
  },

  decode(response: HttpResponse): AsyncIterable<StreamChunk> {
    return decodeAnthropic(response);
  },

  describeFailure(input: AdapterFailureInput): AdapterFailureHint {
    const requestId = input.headers["request-id"] ?? input.headers["x-request-id"];
    let parsed: unknown;
    try {
      parsed = JSON.parse(input.bodyText);
    } catch {
      return requestId === undefined ? {} : { requestId };
    }
    const error = record(record(parsed)?.error);
    // Deliberately NO `code`. The shared classifier already reads the HTTP
    // status, and its quota-before-429 ordering is the reason an exhausted
    // balance does not retry forever; an adapter that overrode the code with
    // Anthropic's own `rate_limit_error` would bypass exactly that check.
    // ANTHROPIC_ERROR_CODES is for the in-band stream error, where no status
    // exists to classify from.
    return {
      ...(requestId === undefined ? {} : { requestId }),
      ...(text(error?.message).length === 0 ? {} : { message: text(error?.message) })
    };
  }
};
