/// <reference types="node" />
import { expect, test } from "vitest";
import { decodeResponses, openaiResponsesAdapter, responseUsage } from "../../src/llm/providers/openaiResponsesAdapter.js";
import { frameBytes, type Json, type WebReply } from "../../src/llm/web/claudeSearch.js";
import type { StreamChunk } from "../../src/llm/streamChunk.js";
import { responsesImageStream } from "../fixtures/nativeResponsesImageStream.js";

async function decode(frames: Json[], options: { plan?: boolean; web?: WebReply } = {}) {
  async function* body() { for (const frame of frames) yield frameBytes(frame); }
  return collect(decodeResponses({ body: body(), status: 200, headers: { "retry-after": "2" } }, options.plan, options.web));
}

async function collect(stream: AsyncIterable<StreamChunk>) {
  const result: StreamChunk[] = [];
  for await (const chunk of stream) result.push(chunk);
  return result;
}

const created = { type: "response.created", response: { id: "answer" }, sequence_number: 1 };
const search = { id: "lookup", type: "web_search_call", status: "completed" };
const added = (item: Json) => ({ type: "response.output_item.added", output_index: 0, item });
const done = (item: Json) => ({ type: "response.output_item.done", output_index: 0, item });
const complete = (output: Json[]) => ({ type: "response.completed", response: { id: "answer", status: "completed", output } });
const incomplete = (reason: string) => ({ type: "response.incomplete", response: {
  id: "answer", status: "incomplete", output: [], incomplete_details: { reason }
} });

test("a hosted search enters the web evidence only when both snapshots agree", async () => {
  const page = { type: "url", url: "https://guide.invalid" };
  const web: WebReply = { limit: 3, sources: [], failed: false };
  const start = [created, added({ ...search, status: "in_progress" }), { type: "response.web_search_call.searching" }];
  const end = done({ ...search, action: { sources: [page] } });
  const result = await decode([...start, end, complete([search])], { web });
  expect(result).toEqual([{ type: "finish", reason: { kind: "stop" } }]);
  expect(web.sources).toEqual([{ page }]);
  await expect(decode([...start, end, complete([{ ...search, status: "failed" }])], { web })).rejects.toThrow("incomplete web answer");
  await expect(decode([...start, done({ ...search, status: "unknown" })], { web })).rejects.toThrow("invalid search result");
  await expect(decode(start)).rejects.toThrow("unsupported media");
  await expect(decode([added({ type: "function_call" })], { web })).rejects.toThrow("tools are unavailable");
});

test("plan limits carry the retry delay without copying company error text", async () => {
  const error = { code: "usage_limit_exceeded", message: "private diagnostic" };
  for (const frame of [{ type: "error", error }, { type: "response.failed", response: { id: "answer", error } }]) {
    const chunks = await decode([frame], { plan: true });
    expect(chunks).toMatchObject([{ type: "finish", reason: { kind: "error",
      failure: { code: "QUOTA", providerRetryAfterMs: 2000, providerDelayHeader: "retry-after" } } }]);
    expect(JSON.stringify(chunks)).not.toContain(error.message);
    expect(await decode([frame])).toMatchObject([{ reason: { kind: "error", failure: { code: "SERVER" } } }]);
  }
  await expect(decode([incomplete("max_output_tokens")], { plan: true })).rejects.toThrow("unfinished ChatGPT answer");
  expect(await decode([incomplete("content_filter")], { plan: true })).toMatchObject([{ reason: { failure: { code: "REFUSAL" } } }]);
  expect(await decode([incomplete("max_output_tokens")])).toEqual([{ type: "finish", reason: { kind: "max_tokens" } }]);
});

test("reasoning summary events stay private and a reasoning-only token cutoff is an error", async () => {
  const item = { type: "reasoning", id: "r", summary: [] };
  const summary = { output_index: 0, item_id: "r", summary_index: 0, type: "response.reasoning_summary_part.added" };
  const chunks = await decode([created, added(item),
    { ...summary, part: { type: "summary_text", text: "private" } },
    { type: "response.reasoning_text.done", item_id: "r", output_index: 0, content_index: 0, text: "private" },
    done(item), incomplete("max_output_tokens")]);
  expect(JSON.stringify(chunks)).not.toContain("private");
  expect(chunks.at(-1)).toMatchObject({ type: "finish", reason: { kind: "error", failure: { code: "INVALID_REQUEST" } } });
  await expect(decode([added(item), summary])).rejects.toThrow("invalid reasoning summary");
  await expect(decode([added(item), done(item), complete([{ ...item, summary: ["changed"] }])])).rejects.toThrow("reasoning snapshot changed");
});

test("completed tool arguments and visible answer words survive fragmented transport", async () => {
  const tool = await collect(openaiResponsesAdapter.decode(responsesImageStream({ toolName: "read", rawArguments: "{}" })));
  expect(tool).toContainEqual(expect.objectContaining({ block: expect.objectContaining({ kind: "tool_use", name: "read", arguments: "{}" }) }));
  expect(tool.at(-1)).toMatchObject({ reason: { kind: "tool_calls" } });
  const text = await collect(openaiResponsesAdapter.decode(responsesImageStream({ text: "Ready", reasoning: "r", phase: "final_answer" })));
  expect(text).toContainEqual({ type: "text-delta", index: 1, text: "Ready" });
  expect(text.at(-1)).toMatchObject({ reason: { kind: "stop" } });
});

test("usage distinguishes cache reads and writes and rejects impossible totals", () => {
  const usage = { input_tokens: 10, output_tokens: 3, total_tokens: 13,
    input_tokens_details: { cached_tokens: 4, cache_write_tokens: 1 }, output_tokens_details: { reasoning_tokens: 2 } };
  expect(responseUsage(usage)).toEqual({ inputTokens: 5, cacheReadTokens: 4, cacheWriteTokens: 1, outputTokens: 3, reasoningTokens: 2 });
  expect(() => responseUsage({ ...usage, total_tokens: 14 })).toThrow("inconsistent total token count");
  expect(() => responseUsage({ ...usage, input_tokens: 4 })).toThrow("breakdown exceeds");
  expect(() => responseUsage({ ...usage, output_tokens: 1 })).toThrow("breakdown exceeds");
  expect(() => responseUsage("unknown")).toThrow("invalid usage");
});

test("duplicate sequence numbers, switched identities and truncated output cannot finish", async () => {
  await expect(decode([created, created])).rejects.toThrow("out-of-order");
  await expect(decode([created, { type: "response.queued", response: { id: "other" } }])).rejects.toThrow("ID changed");
  await expect(decode([created, { type: "error", response_id: "other" }])).rejects.toThrow("ID changed");
  await expect(decode([created, { type: "response.completed", response: { id: "other" } }])).rejects.toThrow("identity mismatch");
  await expect(decode([created])).rejects.toThrow("before a terminal response");
  await expect(decode([created, complete([search])])).rejects.toThrow("terminal output is incomplete");
});

test("HTTP failure details retain the request ID even when the error body is unreadable", () => {
  const input = { status: 429, headers: { "x-request-id": "request-7" }, bodyText: "not JSON" };
  expect(openaiResponsesAdapter.describeFailure?.(input)).toEqual({ requestId: "request-7" });
  const bodyText = JSON.stringify({ error: { message: "limit exceeded", code: "fixture" } });
  expect(openaiResponsesAdapter.describeFailure?.({ ...input, bodyText })).toEqual({
    requestId: "request-7", message: "limit exceeded"
  });
});

test("a local route keeps the signed request bytes and sends no authorization header", () => {
  const body = Buffer.from('{"model":"fixture"}');
  const signal = new AbortController().signal;
  const wire = openaiResponsesAdapter.envelope({ model: "fixture", baseUrl: "https://model.invalid",
    credential: null, body, signal, extraHeaders: { "x-test": "sample" } });
  expect(wire.body).toBe(body);
  expect(wire.signal).toBe(signal);
  expect(wire.headers).not.toHaveProperty("authorization");
  expect(wire.url).toBe("https://model.invalid/v1/responses");
});
