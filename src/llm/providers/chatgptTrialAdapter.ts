/** The local OSS ChatGPT plan permits public Responses streaming, no persistence and no output-token parameter.
 * https://developers.openai.com/siwc/token-sharing-open-source/models-and-inference
 * A trial publishes only the completed text. There is no follow-up, hosted tool or reasoning replay.
 */
import { z } from "zod";
import { LLM_FAILURE_CODE, LlmError } from "../llmFailure.js";
import type { StreamChunk } from "../streamChunk.js";
import type { LlmAdapter } from "../adapter/adapterTypes.js";
import { sseEvents } from "../adapter/sse.js";
import type { HttpResponse } from "../adapter/transport.js";
import { CHATGPT_TRIAL_CAPABILITIES } from "../adapter/providerCapabilities.js";
import { openaiResponsesAdapter, responseUsage } from "./openaiResponsesAdapter.js";

export const CHATGPT_ACCESS_REF = "AMC_CHATGPT_ACCESS_TOKEN";
const wire = z.strictObject({
  model: z.string().min(1), store: z.literal(false), stream: z.literal(true), instructions: z.string().min(1),
  input: z.tuple([z.strictObject({ role: z.literal("user"), content: z.string().min(1) })])
});
function stop(): never { throw new LlmError("ChatGPT did not return a complete, consistent text response.", LLM_FAILURE_CODE.TRANSPORT); }
function refuse(): never { throw new LlmError("ChatGPT declined this request.", LLM_FAILURE_CODE.REFUSAL); }
const record = (value: unknown) => value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : stop();
const integer = (value: unknown) => typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : stop();
const string = (value: unknown) => typeof value === "string" && value.length > 0 ? value : stop();

async function* completedText(response: HttpResponse): AsyncIterable<StreamChunk> {
  let streamId: string | undefined, sequence = -1, bytes = 0;
  const deltas = new Map<string, string>(), kinds = new Map<number, string>();
  for await (const event of sseEvents(response.body)) {
    bytes += Buffer.byteLength(event.data);
    if (bytes > 4 * 1024 * 1024) return stop();
    let frame: Record<string, unknown>;
    try { frame = record(JSON.parse(event.data)); } catch { return stop(); }
    const type = string(frame.type);
    if (event.event !== null && type !== event.event) return stop();
    if (frame.sequence_number !== undefined) {
      const next = integer(frame.sequence_number);
      if (next <= sequence) return stop();
      sequence = next;
    }
    if (frame.response_id && streamId && frame.response_id !== streamId) return stop();
    if (["response.created", "response.in_progress", "response.queued"].includes(type)) {
      const id = string(record(frame.response).id);
      if (streamId && id !== streamId) return stop();
      streamId = id;
      continue;
    }
    if (type === "response.output_item.added" || type === "response.output_item.done") {
      const item = record(frame.item), index = integer(frame.output_index);
      if (item.type !== "reasoning" && item.type !== "message") return stop();
      const key = item.type + ":" + string(item.id);
      if (kinds.has(index) && kinds.get(index) !== key) return stop();
      kinds.set(index, key);
      continue;
    }
    if (type === "response.output_text.delta") {
      const k = integer(frame.output_index) + ":" + integer(frame.content_index);
      deltas.set(k, (deltas.get(k) ?? "") + string(frame.delta));
      continue;
    }
    if (type === "response.content_part.added" || type === "response.content_part.done") {
      const part = record(frame.part);
      if (part.type === "refusal") return refuse();
      if (part.type !== "output_text" && part.type !== "reasoning_text") return stop();
      continue;
    }
    if (type.startsWith("response.refusal.")) return refuse();
    if (type === "response.output_text.done" || /^response\.reasoning(_summary)?_(part|text)\.(added|delta|done)$/.test(type)) continue;
    if (type !== "response.completed") return stop();
    const final = record(frame.response);
    if (final.status !== "completed" || final.error != null || final.incomplete_details != null ||
        (streamId && streamId !== final.id) || !Array.isArray(final.output)) return stop();
    string(final.id);
    const answer: string[] = [];
    for (const [index, raw] of final.output.entries()) {
      const item = record(raw);
      if ((kinds.has(index) && kinds.get(index) !== string(item.type) + ":" + string(item.id)) ||
          (item.status != null && item.status !== "completed")) return stop();
      kinds.delete(index);
      if (item.type === "reasoning") continue;
      if (item.type !== "message" || item.role !== "assistant" || item.status !== "completed" || !Array.isArray(item.content) ||
        (item.phase != null && item.phase !== "final_answer" && item.phase !== "commentary")) return stop();
      for (const [partIndex, value] of item.content.entries()) {
        const part = record(value);
        if (part.type === "refusal") return refuse();
        if (part.type !== "output_text" || (part.annotations != null && (!Array.isArray(part.annotations) || part.annotations.length))) return stop();
        const k = index + ":" + partIndex;
        const text = string(part.text);
        if (deltas.has(k) && deltas.get(k) !== text) return stop();
        deltas.delete(k);
        if (item.phase !== "commentary") answer.push(text);
      }
    }
    const text = answer.join("\n"), usage = responseUsage(final.usage);
    if (kinds.size || deltas.size || !usage || !text.trim() || Buffer.byteLength(text) > 128 * 1024) return stop();
    yield { type: "block-start", index: 0, blockKind: "text" };
    yield { type: "text-delta", index: 0, text };
    yield { type: "block-end", index: 0, block: { kind: "text", text } };
    yield { type: "usage", usage };
    yield { type: "finish", reason: { kind: "stop" } };
    return;
  }
  return stop();
}

export const chatgptTrialAdapter: LlmAdapter = {
  id: "chatgpt-trial", version: 1, encoderId: openaiResponsesAdapter.encoderId, encoderVersion: openaiResponsesAdapter.encoderVersion,
  capabilities: CHATGPT_TRIAL_CAPABILITIES, decode: completedText,
  envelope(input) {
    const data = wire.safeParse(JSON.parse(input.body.toString("utf8")));
    if (input.baseUrl !== "https://api.openai.com" || !input.credential || Object.keys(input.extraHeaders).length ||
        !data.success || data.data.model !== input.model)
      throw new LlmError("This ChatGPT trial needs one reviewed text request.", LLM_FAILURE_CODE.INVALID_REQUEST);
    return openaiResponsesAdapter.envelope(input);
  },
  describeFailure: () => ({ message: "ChatGPT did not complete this run. Check plan access and remaining usage before trying again." })
};
