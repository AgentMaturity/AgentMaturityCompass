/**
 * HP-09 review H2 and M4, at the encoders (the reviewer called them directly): reasoning goes back only to the provider
 * that produced it, and a tool call id is replayed only where the target documents a format it fits. Also review M6:
 * which Claude models think by default, from Anthropic's documentation, and what is sent or refused for each.
 */
import { describe, expect, it } from "vitest";
import { deepseekChatEncoderV2 } from "../src/llm/request/deepseekChatEncoder.js";
import { ollamaChatEncoder } from "../src/llm/request/ollamaChatEncoder.js";
import { anthropicMessagesEncoderV4 } from "../src/llm/request/anthropicMessagesEncoderV4.js";
import type { EncodablePart, EncodableRequest } from "../src/llm/request/requestSpec.js";
import { assertAnthropicThinkingParams } from "../src/llm/providers/anthropicThinkingDefaults.js";

const tools = [{ name: "lookup", description: "look up", parameters: { type: "object", properties: {} } }];
const call = (producer: string | undefined, id = "call_1"): EncodablePart =>
  ({ kind: "tool_use", toolCallId: id, toolName: "lookup", argumentsJson: "{}", ...(producer === undefined ? {} : { producer }) });
const request = (assistant: readonly EncodablePart[], params: Record<string, unknown> = { max_tokens: 64 }, id = "call_1"): EncodableRequest => ({
  model: "m", params, system: null, tools,
  messages: [{ role: "user", parts: [{ kind: "text", text: "hi" }] }, { role: "assistant", parts: assistant },
    { role: "tool", parts: [{ kind: "tool_result", toolCallId: id, isError: false, text: "ok" }] }]
});
const thinking = (producer?: string): EncodablePart => ({ kind: "thinking", text: "PRIVATE REASONING FROM OTHER PROVIDER", ...(producer === undefined ? {} : { producer }) });

describe("reasoning of unknown origin is never sent (review H2)", () => {
  // The encoders cannot know which route they serve (a fixture or compatible route reuses them under its own id); every
  // part the send path builds carries its producer, prepareRequest refuses a producer other than the route (covered on
  // the composed loop in routeFailover.test.ts), and the encoders refuse a part with no producer at all.
  it("the DeepSeek encoder refuses reasoning with no recorded producer and replays tagged reasoning", () => {
    // MUTATION: drop the producer check in deepseekChatEncoder and the reviewer's untagged reasoning is encoded.
    expect(() => deepseekChatEncoderV2.encode(request([thinking(), call("deepseek")]))).toThrow(/reasoning of unknown origin/);
    expect(deepseekChatEncoderV2.encode(request([thinking("deepseek"), call("deepseek")])).toString("utf8")).toContain("\"reasoning_content\":\"PRIVATE REASONING FROM OTHER PROVIDER\"");
  });

  it("the Ollama encoder refuses reasoning with no recorded producer", () => {
    expect(() => ollamaChatEncoder.encode({ ...request([]), tools: null, messages: [{ role: "user", parts: [{ kind: "text", text: "hi" }] },
      { role: "assistant", parts: [thinking(), { kind: "text", text: "answer" }] }] })).toThrow(/reasoning of unknown origin/);
  });
});

describe("foreign tool call ids are checked, not sent unchecked (review M4)", () => {
  it("the Anthropic encoder refuses an id outside its documented pattern ^[a-zA-Z0-9_-]+$", () => {
    const ollamaId = "amc-ollama-call-v1:eyJ0ZXN0IjoxfQ";
    // MUTATION: drop anthropicToolId and the ':' id is encoded.
    expect(() => anthropicMessagesEncoderV4.encode(request([call("ollama", ollamaId)], { max_tokens: 64, stream: true }, ollamaId))).toThrow(/does not fit the Anthropic id format/);
    expect(anthropicMessagesEncoderV4.encode(request([call("openai", "call_AbC-1")], { max_tokens: 64, stream: true }, "call_AbC-1")).toString("utf8")).toContain("\"id\":\"call_AbC-1\"");
  });

});

describe("Claude thinking and effort settings Anthropic documents as a 400 (review M6)", () => {
  it("adds nothing to a request: models that think by default are sent what the person asked, with or without tools", () => {
    for (const model of ["claude-opus-5", "claude-sonnet-5", "claude-haiku-5-5", "claude-opus-5-5", "claude-fable-5-2", "claude-sonnet-5-5", "claude-opus-4-7"]) {
      expect(() => assertAnthropicThinkingParams(model, { max_tokens: 8 }), model).not.toThrow();
    }
  });

  it("refuses turning thinking off on a model that cannot, and refuses disabled beside xhigh or max where documented", () => {
    // MUTATION: drop the ALWAYS_ON branch and --effort off reaches claude-opus-5-5 (a documented 400).
    for (const model of ["claude-opus-5-5", "claude-fable-5-2", "claude-sonnet-5-5", "claude-mythos-preview"]) {
      expect(() => assertAnthropicThinkingParams(model, { thinking: { type: "disabled" } }), model).toThrow(/cannot turn thinking off/);
    }
    // The id match is exact: claude-opus-5 is not claude-opus-5-5, and accepts disabled at effort high or below.
    expect(() => assertAnthropicThinkingParams("claude-opus-5", { thinking: { type: "disabled" }, output_config: { effort: "high" } })).not.toThrow();
    expect(() => assertAnthropicThinkingParams("claude-opus-5", { thinking: { type: "disabled" }, output_config: { effort: "max" } })).toThrow(/effort high or below/);
    expect(() => assertAnthropicThinkingParams("claude-haiku-5-5-20261001", { thinking: { type: "disabled" }, output_config: { effort: "xhigh" } })).toThrow(/effort high or below/);
  });

  it("refuses effort where Anthropic documents none, and max where it is not listed", () => {
    expect(() => assertAnthropicThinkingParams("claude-sonnet-4-20250514", { output_config: { effort: "low" } })).toThrow(/not documented for Claude model/);
    expect(() => assertAnthropicThinkingParams("claude-3-haiku", { output_config: { effort: "high" } })).toThrow(/not documented/);
    expect(() => assertAnthropicThinkingParams("claude-opus-4-5-20251101", { output_config: { effort: "max" } })).toThrow(/not documented/);
    expect(() => assertAnthropicThinkingParams("claude-opus-4-5-20251101", { output_config: { effort: "high" } })).not.toThrow();
  });
});
