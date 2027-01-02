/** A Codex CLI trial uses the same signed message encoding as a native text request.
 * The complete Buffer goes to stdin unchanged. The .invalid address is an internal
 * routing label. Codex controls its own upstream connection and model selection. */
import { z } from "zod";
import type { LlmAdapter } from "../adapter/adapterTypes.js";
import { CODEX_TRIAL_CAPABILITIES } from "../adapter/providerCapabilities.js";
import type { HttpResponse, HttpTransport } from "../adapter/transport.js";
import { LLM_FAILURE_CODE, LlmError } from "../llmFailure.js";
import type { StreamChunk } from "../streamChunk.js";
import { openaiAdapter } from "./openaiAdapter.js";

import { CODEX_MODEL } from "../studioProviders.js";
export { CODEX_MODEL };
export const CODEX_ORIGIN = "https://codex-cli.invalid";
export const CODEX_REQUEST = CODEX_ORIGIN + "/exec";
const content = z.string().min(1).max(32_768);
const request = z.strictObject({
  model: z.literal(CODEX_MODEL), stream: z.literal(true),
  stream_options: z.strictObject({ include_usage: z.literal(true) }),
  messages: z.tuple([z.strictObject({ role: z.literal("system"), content }), z.strictObject({ role: z.literal("user"), content })])
});

function readRequest(bytes: Buffer): unknown {
  if (!bytes.length || bytes.length > 128 * 1024) return undefined;
  try { return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)); }
  catch { return undefined; }
}

export function validCodexInput(bytes: Buffer): boolean {
  return request.safeParse(readRequest(bytes)).success;
}

const count = z.number().int().nonnegative();
const transcript = z.tuple([
  z.strictObject({ type: z.literal("thread.started"), thread_id: z.string().min(1) }),
  z.strictObject({ type: z.literal("turn.started") }),
  z.strictObject({ type: z.literal("item.completed"),
    item: z.strictObject({ type: z.literal("agent_message"), phase: z.literal("final_answer").optional(), id: z.string().min(1), text: z.string().min(1) }) }),
  z.strictObject({ type: z.literal("turn.completed"), usage: z.strictObject({
    input_tokens: count.positive(), cached_input_tokens: count, cache_write_input_tokens: z.literal(0).optional(),
    output_tokens: count.positive(), reasoning_output_tokens: count.optional()
  }) })
]);

function incomplete(): never {
  throw new LlmError("Codex did not return one complete plain-text answer.", LLM_FAILURE_CODE.TRANSPORT);
}

/** No partial claim can be exposed as an answer. Only a complete turn without
 * tool events, errors, another answer or additional turns can be recorded. */
export function readCodexTranscript(bytes: Buffer, limit: number): { text: string; usage: z.infer<typeof transcript>[3]["usage"] } {
  let rows: unknown;
  try {
    const lines = new TextDecoder("utf-8", { fatal: true }).decode(bytes).trim().split(/\r?\n/u);
    if (lines.length !== 4) return incomplete();
    rows = lines.map(line => JSON.parse(line));
  } catch { return incomplete(); }
  const parsed = transcript.safeParse(rows);
  if (!parsed.success) return incomplete();
  const [, , { item: { text } }, { usage }] = parsed.data;
  if (!text.trim() || Buffer.byteLength(text) > limit || usage.cached_input_tokens > usage.input_tokens ||
      (usage.reasoning_output_tokens ?? 0) > usage.output_tokens) return incomplete();
  return { text, usage };
}

async function* decode(response: HttpResponse): AsyncIterable<StreamChunk> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of response.body) {
    if ((size += chunk.length) > 256 * 1024) return incomplete();
    chunks.push(chunk);
  }
  const { text, usage } = readCodexTranscript(Buffer.concat(chunks), 65_536);
  yield { type: "block-start", index: 0, blockKind: "text" };
  yield { type: "text-delta", index: 0, text };
  yield { type: "block-end", index: 0, block: { kind: "text", text } };
  yield { type: "usage", usage: { inputTokens: usage.input_tokens - usage.cached_input_tokens,
    cacheReadTokens: usage.cached_input_tokens, outputTokens: usage.output_tokens,
    ...(usage.reasoning_output_tokens === undefined ? {} : { reasoningTokens: usage.reasoning_output_tokens }) } };
  yield { type: "finish", reason: { kind: "stop" } };
}

function envelope(matches: (bytes: Buffer) => boolean): LlmAdapter["envelope"] {
  return ({ model, credential, extraHeaders, baseUrl, body, signal }) => {
    if (model !== CODEX_MODEL || credential !== null || Object.keys(extraHeaders).length || baseUrl !== CODEX_ORIGIN ||
        (body.length > 0 && !matches(body)))
      throw new LlmError("Codex needs a reviewed text request.", LLM_FAILURE_CODE.INVALID_REQUEST);
    return { url: CODEX_REQUEST, method: "POST", headers: { "content-type": "application/json", accept: "application/x-ndjson" },
      body, ...(signal ? { signal } : {}) };
  };
}

export const codexTrialAdapter: LlmAdapter = {
  id: "codex-exec", version: 1, encoderId: openaiAdapter.encoderId, encoderVersion: openaiAdapter.encoderVersion,
  capabilities: CODEX_TRIAL_CAPABILITIES, decode, envelope: envelope(validCodexInput)
};

/** A separate, single-use conversation for the two displayed board prompts. The next message
 * must contain the accepted first answer exactly. A failed or repeated submission ends the run. */
export function codexBoardExchange(system: string, prompts: readonly string[], send: HttpTransport) {
  if (prompts.length !== 2 || [system, ...prompts].some(text => !content.safeParse(text).success))
    throw new Error("Review both fictional prompts first.");
  const instruction = z.strictObject({ role: z.literal("system"), content: z.literal(system) });
  const first = z.strictObject({ role: z.literal("user"), content: z.literal(prompts[0]!) });
  const opening = request.extend({ messages: z.tuple([instruction, first]) });
  const update = request.extend({ messages: z.tuple([instruction, first,
    z.strictObject({ role: z.literal("assistant"), content }),
    z.strictObject({ role: z.literal("user"), content: z.literal(prompts[1]!) })]) });
  let used = 0, previous: string | undefined;
  const matches = (bytes: Buffer): boolean => {
    const parsed = readRequest(bytes);
    if (used === 0) return opening.safeParse(parsed).success;
    if (used !== 1 || !previous) return false;
    const next = update.safeParse(parsed);
    return next.success && next.data.messages[2].content === previous;
  };
  const adapter: LlmAdapter = {
    ...codexTrialAdapter, envelope: envelope(matches),
    async *decode(response) {
      for await (const chunk of decode(response)) {
        if (used === 1 && chunk.type === "text-delta") previous = chunk.text;
        yield chunk;
      }
    }
  };
  const transport: HttpTransport = async input => {
    if (!matches(input.body)) {
      used = 2;
      throw new Error("The two reviewed requests must run once, in order.");
    }
    used++;
    return send(input);
  };
  return { adapter, transport };
}
