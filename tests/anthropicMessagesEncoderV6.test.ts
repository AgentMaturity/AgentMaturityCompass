/**
 * anthropic-messages@6/@7 (HP-53): v4/v5's exact bytes when no thinking part is present, plus signed thinking replay
 * that never invents, alters or moves a block. Wire shape checked against the documented Messages API rules, not the
 * live API.
 */
import { describe, expect, test } from "vitest";
import { anthropicMessagesEncoderV4 } from "../src/llm/request/anthropicMessagesEncoderV4.js";
import { anthropicMessagesEncoderV6 } from "../src/llm/request/anthropicMessagesEncoderV6.js";
import { anthropicMessagesEncoderV5, anthropicMessagesEncoderV7 } from "../src/llm/request/cacheRetentionEncoders.js";
import { anthropicThinkingRowMeta, readRecordedAnthropicThinking } from "../src/session/anthropicThinkingMeta.js";
import type { EncodablePart, EncodableRequest } from "../src/llm/request/requestSpec.js";

const MODEL = "claude-fixture-a";
const toolUse: EncodablePart = { kind: "tool_use", toolCallId: "toolu_1", toolName: "echo", argumentsJson: "{\"text\":\"ping\"}" };
const plain: EncodableRequest = {
  model: MODEL, params: { max_tokens: 64, stream: true }, system: "Be brief.",
  tools: [{ name: "echo", description: "Echo", parameters: { type: "object", properties: {} } }],
  messages: [
    { role: "user", parts: [{ kind: "text", text: "Echo ping." }] },
    { role: "assistant", parts: [{ kind: "text", text: "Calling echo." }, toolUse] },
    { role: "tool", parts: [{ kind: "tool_result", toolCallId: "toolu_1", isError: false, text: "pong" }] }
  ]
};
const withThinking = (thinking: EncodablePart): EncodableRequest => ({
  ...plain, messages: [plain.messages[0]!, { role: "assistant", parts: [thinking, toolUse] }, plain.messages[2]!]
});
const assistant = (bytes: Buffer) => (JSON.parse(bytes.toString("utf8")) as { messages: { content: unknown[] }[] }).messages[1]!.content;

describe("anthropic-messages@6 and @7 (not live acceptance)", () => {
  test("without thinking, @6 writes @4's bytes and @7 writes @5's, with and without a retention option", () => {
    expect(anthropicMessagesEncoderV6.encode(plain).equals(anthropicMessagesEncoderV4.encode(plain))).toBe(true);
    expect(anthropicMessagesEncoderV7.encode(plain).equals(anthropicMessagesEncoderV5.encode(plain))).toBe(true);
    for (const cacheRetention of ["short", "long"]) {
      const retained = { ...plain, params: { ...plain.params, cacheRetention } };
      expect(anthropicMessagesEncoderV7.encode(retained).equals(anthropicMessagesEncoderV5.encode(retained))).toBe(true);
    }
    expect(anthropicMessagesEncoderV6.version).toBe(6);
    expect(anthropicMessagesEncoderV7.version).toBe(7);
  });

  test("a signed block goes back unchanged, first in its assistant message, before the tool_use", () => {
    const signed = withThinking({ kind: "thinking", text: "private", anthropic: { signature: "SIG-1", model: MODEL } });
    for (const encoder of [anthropicMessagesEncoderV6, anthropicMessagesEncoderV7]) {
      expect(assistant(encoder.encode(signed))).toEqual([
        { type: "thinking", thinking: "private", signature: "SIG-1" },
        { type: "tool_use", id: "toolu_1", name: "echo", input: { text: "ping" } }]);
    }
  });

  test("a redacted block goes back as received", () => {
    const redacted = withThinking({ kind: "thinking", text: "", anthropic: { redactedData: "ENCRYPTED", model: MODEL } });
    expect(assistant(anthropicMessagesEncoderV6.encode(redacted))[0]).toEqual({ type: "redacted_thinking", data: "ENCRYPTED" });
  });

  test("REFUSED: an unsigned block, a block from another model, and any thinking on the frozen @4/@5", () => {
    const unsigned = withThinking({ kind: "thinking", text: "private" });
    expect(() => anthropicMessagesEncoderV6.encode(unsigned)).toThrow(/no recorded provider signature/);
    expect(() => anthropicMessagesEncoderV7.encode(unsigned)).toThrow(/no recorded provider signature/);
    const foreign = withThinking({ kind: "thinking", text: "private", anthropic: { signature: "SIG-1", model: "claude-fixture-b" } });
    expect(() => anthropicMessagesEncoderV6.encode(foreign)).toThrow("This turn holds thinking from Claude model claude-fixture-b; it is never sent to model claude-fixture-a.");
    const signed = withThinking({ kind: "thinking", text: "private", anthropic: { signature: "SIG-1", model: MODEL } });
    expect(() => anthropicMessagesEncoderV4.encode(signed)).toThrow(/unsigned replay is unsupported/);
    expect(() => anthropicMessagesEncoderV5.encode(signed)).toThrow(/unsigned replay is unsupported/);
  });
});

describe("recorded Anthropic thinking fields", () => {
  const header = "header-1";
  test("a well-formed signature or redacted block is read back frozen", () => {
    const read = readRecordedAnthropicThinking({ version: 1, signature: "SIG", headerEventId: header }, "text");
    expect(read).toEqual({ version: 1, signature: "SIG", headerEventId: header });
    expect(Object.isFrozen(read)).toBe(true);
    expect(readRecordedAnthropicThinking({ version: 1, redactedData: "DATA", headerEventId: header }, "")).toEqual({ version: 1, redactedData: "DATA", headerEventId: header });
  });

  test.each([
    ["null", null, "t"], ["an array", [], "t"], ["version 2", { version: 2, signature: "S", headerEventId: header }, "t"],
    ["an extra key", { version: 1, signature: "S", headerEventId: header, extra: 1 }, "t"],
    ["no header id", { version: 1, signature: "S" }, "t"], ["both fields", { version: 1, signature: "S", redactedData: "D", headerEventId: header }, "t"],
    ["neither field", { version: 1, headerEventId: header }, "t"], ["an empty signature", { version: 1, signature: "", headerEventId: header }, "t"],
    ["a control character", { version: 1, signature: "S\nX", headerEventId: header }, "t"],
    ["an oversized signature", { version: 1, signature: "S".repeat(1024 * 1024 + 1), headerEventId: header }, "t"],
    ["redacted data with text", { version: 1, redactedData: "D", headerEventId: header }, "not empty"],
    ["a non-string signature", { version: 1, signature: 7, headerEventId: header }, "t"]
  ])("REFUSED: %s is not recorded, so the block can never be replayed", (_label, value, text) => {
    expect(readRecordedAnthropicThinking(value, text)).toBeNull();
    expect(anthropicThinkingRowMeta({ blockKind: "thinking", content: Buffer.from(text), anthropic: value })).toEqual({});
  });

  test("only a thinking row records the fields", () => {
    const anthropic = { version: 1, signature: "SIG", headerEventId: header };
    expect(anthropicThinkingRowMeta({ blockKind: "thinking", content: "t", anthropic })).toEqual({ anthropic });
    expect(anthropicThinkingRowMeta({ blockKind: "text", content: "t", anthropic })).toEqual({});
    expect(anthropicThinkingRowMeta({ blockKind: "thinking", content: "t" })).toEqual({});
  });
});
