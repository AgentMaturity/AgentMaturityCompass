/// <reference types="node" />
import { expect, test } from "vitest";
import { claudeSearch, frameBytes, type Json, type WebReply } from "../../src/llm/web/claudeSearch.js";
import { openaiSources } from "../../src/llm/web/openaiSearch.js";
import { claudeWebEncoder, openaiWebEncoder } from "../../src/llm/web/webRequest.js";
import { helperTextEncoder } from "../../src/llm/request/helperTextEncoder.js";
import type { EncodableRequest } from "../../src/llm/request/requestSpec.js";
import type { Continuation } from "../../src/llm/web/webLimits.js";

const page = { type: "url", url: "https://guide.invalid/topic" };
const citation = { ...page, type: "url_citation", start_index: 0, end_index: 2 };
const completed = { type: "web_search_call", status: "completed" };
const message = (annotations?: unknown) => ({ type: "message", content: [{ text: "🌍a", annotations }] });
const error = "The AI company sent an incomplete web answer";
function sources(output: Json[], snapshots = output, usage?: number) {
  const reply: WebReply = { limit: 3, failed: false, sources: [] };
  const tool_usage = usage === undefined ? undefined : { web_search: { num_requests: usage } };
  openaiSources(reply, { output, tool_usage }, new Map(snapshots.entries()));
  return reply;
}

test("Responses keeps URL sources and Unicode citation offsets from the last complete snapshot", () => {
  const call = { ...completed, action: { sources: [page, { type: "other" }] } };
  const reply = sources([completed, message(), message()], [call, message(), message([citation])], 1);
  expect(reply).toMatchObject({ searched: true, failed: false, searches: 1, sources: [
    { page }, { page: citation, citation: { block: 1, start: 0, end: 2 } }
  ] });
  expect(sources([{ ...completed, status: "failed" }])).toMatchObject({ failed: true, sources: [] });
  expect(sources([completed])).toMatchObject({ searched: true, sources: [] });
});

test("Responses rejects missing or inconsistent snapshots, extra searches and malformed references", () => {
  expect(() => sources([completed], [])).toThrow(error);
  expect(() => sources([completed], [{ ...completed, status: "failed" }])).toThrow(error);
  expect(() => sources([completed], [completed], 4)).toThrow(error);
  expect(() => sources(Array<Json>(4).fill(completed))).toThrow(error);
  expect(() => sources([{ ...completed, action: { sources: page } }])).toThrow(error);
  for (const annotations of [citation, [page], [{ ...citation, start_index: 2 }], [{ ...citation, end_index: 3 }],
    [{ ...citation, start_index: -1 }], [null]]) {
    expect(() => sources([message(annotations)])).toThrow(error);
  }
});

const call = { type: "server_tool_use", name: "web_search", id: "search" };
const hit = { ...page, type: "web_search_result" };
const result = { type: "web_search_tool_result", tool_use_id: "search", content: [hit] };
const reference = { ...page, type: "web_search_result_location" };
const stop = { type: "message_stop" };
function block(index: number, content_block: Json, ...deltas: Json[]) {
  return [{ type: "content_block_start", index, content_block },
    ...deltas.map(delta => ({ type: "content_block_delta", index, delta })), { type: "content_block_stop", index }];
}
function end(stop_reason: string, web_search_requests: number) {
  return { type: "message_delta", delta: { stop_reason }, usage: { server_tool_use: { web_search_requests } } };
}
async function stream(frames: Json[], prior?: Continuation) {
  const reply: WebReply = { limit: 3, sources: [], failed: false };
  async function* body() {
    for (const frame of frames) yield frameBytes(frame);
  }
  const visible: Json[] = [];
  for await (const bytes of claudeSearch(body(), reply, prior)) {
    visible.push(JSON.parse(Buffer.from(bytes).toString().slice(6)));
  }
  return { reply, visible };
}

test("Claude hides hosted calls, renumbers visible blocks and carries only complete blocks through a pause", async () => {
  const { reply, visible } = await stream([
    ...block(0, call, { type: "input_json_delta", partial_json: '{"query":"guide"}' }),
    ...block(1, result),
    ...block(2, { type: "thinking" }, { type: "thinking_delta", thinking: "draft" }, { type: "signature_delta", signature: "tag" }),
    ...block(3, { type: "text" }, { type: "text_delta", text: "🌍a" }, { type: "citations_delta", citation: reference }),
    end("pause_turn", 1), stop
  ]);
  expect(visible.filter(f => f.type === "content_block_start").map(f => f.index)).toEqual([0, 1]);
  expect(JSON.stringify(visible)).not.toContain("query");
  expect(visible.at(-2)?.delta).toEqual({ stop_reason: "max_tokens" });
  expect(reply.continuation).toMatchObject({ counted: 1, remaining: 2, attempt: 1,
    blocks: [{ input: { query: "guide" } }, result, { thinking: "draft", signature: "tag" }, { text: "🌍a" }] });
  const resumed = await stream([...block(0, { type: "text", text: "ok", citations: [reference] }), end("end_turn", 0), stop],
    reply.continuation);
  expect(resumed.reply.sources).toEqual([{ page: hit }, { page: reference, citation: { block: 0, start: 0, end: 2 } },
    { page: reference, citation: { block: 1, start: 0, end: 2 } }]);
});

test("a failed search remains visible across a pause and page excerpts prevent continuation", async () => {
  const failed = { ...result, content: { type: "web_search_tool_result_error" } };
  const { reply } = await stream([...block(0, call), ...block(1, failed), end("pause_turn", 1), stop]);
  expect(reply.failed).toBe(true);
  expect((await stream([stop], reply.continuation)).reply.failed).toBe(true);
  const excerpt = { ...reference, cited_text: "page excerpt" };
  const paused = await stream([...block(0, { type: "text", citations: [excerpt] }), end("pause_turn", 1), stop]);
  expect(paused.reply.paused).toBe(true);
  expect(paused.reply.continuation).toBeUndefined();
});

test("Claude rejects orphaned results, mismatched deltas, duplicate calls and incomplete streams", async () => {
  for (const frames of [
    [{}], block(1, call), block(0, result), block(0, { ...call, name: "read" }), block(0, { type: "tool_use" }),
    [...block(0, call), ...block(1, call)], [...block(0, call), stop], [block(0, call)[0]!, stop],
    [...block(0, call), ...block(1, { ...result, content: [page] })], [end("tool_use", 1)], [end("end_turn", 4), stop],
    block(0, { type: "text" }, { type: "thinking_delta", thinking: "draft" })
  ]) await expect(stream(frames)).rejects.toThrow(error);
});

const question = { role: "user", parts: [{ kind: "text", text: "Why?" }] } as const;
const answer = { role: "assistant", parts: [{ kind: "text", text: "A" }, { kind: "text", text: "B" }] } as const;
const request: EncodableRequest = { model: "fixture", messages: [question], params: {}, tools: null, system: "private label" };

test("web requests cap hosted calls and a continuation replaces partial assistant history", () => {
  const open = JSON.parse(openaiWebEncoder.encode(request).toString());
  expect(open).toMatchObject({ store: false, max_tool_calls: 3, tools: [{ type: "web_search" }],
    include: ["web_search_call.action.sources"] });
  const params = { max_tokens: 128 };
  const first = JSON.parse(claudeWebEncoder.encode({ ...request, params }).toString());
  expect(first.tools).toMatchObject([{ name: "web_search", max_uses: 3 }]);
  const webContinuation = { counted: 1, attempt: 1, remaining: 2, blocks: [call] };
  const next = JSON.parse(claudeWebEncoder.encode({ ...request, messages: [question, answer], params: { ...params, webContinuation } }).toString());
  expect(next.messages).toEqual([first.messages[0], { role: "assistant", content: [call] }]);
  expect(next.tools).toMatchObject([{ max_uses: 2 }]);
  expect(next).not.toHaveProperty("webContinuation");
});

test("helper stdin joins assistant fragments, excludes system text and refuses non-text history", () => {
  const encode = (messages: EncodableRequest["messages"]) => helperTextEncoder.encode({ ...request, messages });
  expect(encode([question, answer, question]).toString()).toBe(
    '[{"role":"user","text":"Why?"},{"role":"assistant","text":"AB"},{"role":"user","text":"Why?"}]');
  expect(() => encode([answer])).toThrow("without tools");
  expect(() => helperTextEncoder.encode({ ...request, tools: [{ name: "read", description: "Read", parameters: {} }] })).toThrow("without tools");
  expect(() => encode([{ ...question, role: "system" }, question])).toThrow("Unexpected helper message");
  expect(() => encode([{ role: "assistant", parts: [{ kind: "thinking", text: "notes" }] }, question])).toThrow("only text");
  expect(() => encode([{ role: "user", parts: [{ kind: "text", text: "é".repeat(65536) }] }])).toThrow("too long");
});
