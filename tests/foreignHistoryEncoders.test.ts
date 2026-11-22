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
import { anthropicThinkingParams } from "../src/llm/providers/anthropicThinkingDefaults.js";

const tools = [{ name: "lookup", description: "look up", parameters: { type: "object", properties: {} } }];
const call = (producer: string | undefined, id = "call_1"): EncodablePart =>
  ({ kind: "tool_use", toolCallId: id, toolName: "lookup", argumentsJson: "{}", ...(producer === undefined ? {} : { producer }) });
const request = (assistant: readonly EncodablePart[], params: Record<string, unknown> = { max_tokens: 64 }, id = "call_1"): EncodableRequest => ({
  model: "m", params, system: null, tools,
  messages: [{ role: "user", parts: [{ kind: "text", text: "hi" }] }, { role: "assistant", parts: assistant },
    { role: "tool", parts: [{ kind: "tool_result", toolCallId: id, isError: false, text: "ok" }] }]
});
const thinking = (producer?: string): EncodablePart => ({ kind: "thinking", text: "PRIVATE REASONING FROM OTHER PROVIDER", ...(producer === undefined ? {} : { producer }) });

describe("foreign reasoning never reaches another provider (review H2)", () => {
  it("the DeepSeek encoder refuses reasoning another provider produced, or of unknown origin, and replays its own", () => {
    // MUTATION: drop the producer check in deepseekChatEncoder and the first two encode the private reasoning.
    expect(() => deepseekChatEncoderV2.encode(request([thinking("ollama"), call("deepseek")]))).toThrow(/reasoning from another provider/);
    expect(() => deepseekChatEncoderV2.encode(request([thinking(), call("deepseek")]))).toThrow(/reasoning from another provider/);
    expect(deepseekChatEncoderV2.encode(request([thinking("deepseek"), call("deepseek")])).toString("utf8")).toContain("\"reasoning_content\":\"PRIVATE REASONING FROM OTHER PROVIDER\"");
  });

  it("the Ollama encoder refuses reasoning another provider produced", () => {
    expect(() => ollamaChatEncoder.encode({ ...request([]), tools: null, messages: [{ role: "user", parts: [{ kind: "text", text: "hi" }] },
      { role: "assistant", parts: [thinking("deepseek"), { kind: "text", text: "answer" }] }] })).toThrow(/reasoning from another provider/);
  });
});

describe("foreign tool call ids are checked, not sent unchecked (review M4)", () => {
  it("the Anthropic encoder refuses an id outside its documented pattern ^[a-zA-Z0-9_-]+$", () => {
    const ollamaId = "amc-ollama-call-v1:eyJ0ZXN0IjoxfQ";
    // MUTATION: drop anthropicToolId and the ':' id is encoded.
    expect(() => anthropicMessagesEncoderV4.encode(request([call("ollama", ollamaId)], { max_tokens: 64, stream: true }, ollamaId))).toThrow(/does not fit the Anthropic id format/);
    expect(anthropicMessagesEncoderV4.encode(request([call("openai", "call_AbC-1")], { max_tokens: 64, stream: true }, "call_AbC-1")).toString("utf8")).toContain("\"id\":\"call_AbC-1\"");
  });

  it("the DeepSeek encoder refuses another provider's call ids (no documented format) and keeps its own", () => {
    expect(() => deepseekChatEncoderV2.encode(request([call("openai")]))).toThrow(/tool call id from another provider/);
    expect(deepseekChatEncoderV2.encode(request([call("deepseek")], { max_tokens: 64, thinking: { type: "disabled" } })).toString("utf8")).toContain("\"id\":\"call_1\"");
  });
});

describe("Claude models that think by default (review M6)", () => {
  it("sends the explicit disable to a model that can turn thinking off, and leaves a model that does not think by default alone", () => {
    // MUTATION: return params unchanged for DISABLEABLE models and claude-opus-5 runs tools with thinking it cannot send back.
    expect(anthropicThinkingParams("claude-opus-5", { max_tokens: 8 }, true)).toEqual({ max_tokens: 8, thinking: { type: "disabled" } });
    expect(anthropicThinkingParams("claude-sonnet-5-20261001", { max_tokens: 8 }, true)).toEqual({ max_tokens: 8, thinking: { type: "disabled" } });
    expect(anthropicThinkingParams("claude-haiku-5-5", { max_tokens: 8, output_config: { effort: "low" } }, true))
      .toEqual({ max_tokens: 8, output_config: { effort: "low" }, thinking: { type: "disabled" } });
    expect(anthropicThinkingParams("claude-opus-4-7", { max_tokens: 8 }, true)).toEqual({ max_tokens: 8 });
    expect(anthropicThinkingParams("claude-sonnet-4-20250514", { max_tokens: 8 }, true)).toEqual({ max_tokens: 8 });
  });

  it("refuses tools or a later turn on a model that always thinks, refuses turning it off there, and admits a single tools-free turn", () => {
    for (const model of ["claude-opus-5-5", "claude-fable-5-2", "claude-sonnet-5-5", "claude-mythos-preview"]) {
      expect(() => anthropicThinkingParams(model, { max_tokens: 8 }, true), model).toThrow(/always thinks/);
      expect(() => anthropicThinkingParams(model, { max_tokens: 8, thinking: { type: "disabled" } }, false), model).toThrow(/cannot turn thinking off/);
      expect(anthropicThinkingParams(model, { max_tokens: 8 }, false)).toEqual({ max_tokens: 8 });
    }
    // The id match is exact: claude-opus-5 is not claude-opus-5-5.
    expect(anthropicThinkingParams("claude-opus-5", { max_tokens: 8 }, false)).toEqual({ max_tokens: 8, thinking: { type: "disabled" } });
  });

  it("refuses effort where Anthropic documents none, max where it is not listed, and disable beside xhigh or max where documented", () => {
    expect(() => anthropicThinkingParams("claude-sonnet-4-20250514", { output_config: { effort: "low" } }, false)).toThrow(/not documented for Claude model/);
    expect(() => anthropicThinkingParams("claude-3-haiku", { output_config: { effort: "high" } }, false)).toThrow(/not documented/);
    expect(() => anthropicThinkingParams("claude-opus-4-5-20251101", { output_config: { effort: "max" } }, false)).toThrow(/not documented/);
    expect(anthropicThinkingParams("claude-opus-4-5-20251101", { output_config: { effort: "high" } }, false)).toEqual({ output_config: { effort: "high" } });
    expect(() => anthropicThinkingParams("claude-opus-5", { output_config: { effort: "max" } }, true)).toThrow(/effort high or below/);
    expect(() => anthropicThinkingParams("claude-haiku-5-5", { output_config: { effort: "xhigh" }, thinking: { type: "disabled" } }, true)).toThrow(/effort high or below/);
  });
});
