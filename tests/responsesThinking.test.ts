import { openaiResponsesEncoderV5 as encoder } from "../src/llm/request/openaiResponsesEncoderV5.js";
import { openaiResponsesEncoderV3 as old } from "../src/llm/request/openaiResponsesEncoderV3.js";
import { anthropicMessagesEncoder } from "../src/llm/request/anthropicMessagesEncoder.js";
import { assertRequestCapabilities, ANTHROPIC_CAPABILITIES } from "../src/llm/adapter/providerCapabilities.js";
import { expect, test } from "vitest";
import { openaiResponsesAdapter } from "../src/llm/providers/openaiResponsesAdapter.js";
import { responsesImageStream } from "./fixtures/nativeResponsesImageStream.js";

async function read(phase: string) {
  const chunks = [];
  for await (const chunk of openaiResponsesAdapter.decode(responsesImageStream({ phase, reasoning: "rs1", text: "visible" }))) chunks.push(chunk);
  return chunks;
}
test.each(["commentary", "final_answer"])("keeps empty reasoning and %s apart from visible words", async phase => {
  const chunks = await read(phase);
  expect(chunks.filter(c => c.type === "text-delta")).toEqual([{ type: "text-delta", index: 1, text: "visible" }]);
  expect(chunks.filter(c => c.type === "block-end")).toMatchObject([
    { block: { kind: "thinking", text: "", openai: { version: 1, item: expect.stringContaining("encrypted_content") } } },
    { block: { kind: "text", text: "visible", openai: { version: 1, phase } } }
  ]);
});
test("an unknown phase stops the answer", async () => {
  await expect(read("unknown")).rejects.toThrow(/phase/);
});
test("unknown items still fail", async () => {
  const response = responsesImageStream();
  const stream = openaiResponsesAdapter.decode({ ...response, body: (async function* () {
    yield Buffer.from('data: {"type":"response.output_item.added","output_index":0,"item":{"type":"future"}}\n\n');
  })() });
  await expect(stream[Symbol.asyncIterator]().next()).rejects.toThrow(/unsupported/);
});

test("Responses v5 keeps effort and refuses changed models, missing items and other protocols", async () => {
  const item = JSON.stringify({ type: "reasoning", id: "rs", summary: [], encrypted_content: "opaque" });
  const request = { system: null, tools: null, params: {}, model: "a", messages: [
    { role: "assistant" as const, parts: [{ kind: "thinking" as const, text: "", openai: { version: 1 as const, model: "a", item } }] }
  ] };
  expect(JSON.parse(encoder.encode(request).toString()).input).toEqual([JSON.parse(item)]);
  expect(() => assertRequestCapabilities(ANTHROPIC_CAPABILITIES, request)).toThrow();
  expect(() => old.encode(request)).toThrow();
  expect(() => encoder.encode({ ...request, model: "b" })).toThrow();
  const withEffort = encoder.encode({ ...request, params: { reasoning: { effort: "low" } } });
  expect(JSON.parse(withEffort.toString())).toMatchObject({ input: [JSON.parse(item)], reasoning: { effort: "low" } });
  expect(() => encoder.encode({ ...request, params: { reasoning_effort: "low" } })).toThrow();
  expect(() => encoder.encode({ ...request, messages: [{ role: "assistant", parts: [{ kind: "thinking", text: "" }] }] })).toThrow();
  const plain = { ...request, messages: [{ role: "user" as const, parts: [{ kind: "text" as const, text: "hello" }] }] };
  expect(encoder.encode(plain)).toEqual(old.encode(plain));
  expect(old.encode(plain).toString()).toBe('{"input":[{"content":"hello","role":"user"}],"model":"a","store":false,"stream":true}');
});

test("another AI and another OpenAI model get the words of an answer without its label", () => {
  const request = { system: null, tools: null, params: {}, model: "b", messages: [
    { role: "user" as const, parts: [{ kind: "text" as const, text: "First" }] },
    { role: "assistant" as const, parts: [{ kind: "text" as const, text: "Answer", openai: { version: 1 as const, model: "a", phase: "final_answer" as const } }] },
    { role: "user" as const, parts: [{ kind: "text" as const, text: "Next" }] }
  ] };
  expect(() => assertRequestCapabilities(ANTHROPIC_CAPABILITIES, request)).not.toThrow();
  for (const wire of [encoder.encode(request).toString(), anthropicMessagesEncoder.encode({ ...request, params: { max_tokens: 8 } }).toString()]) {
    expect(wire).toContain("Answer");
    expect(wire).not.toContain("final_answer");
  }
  expect(encoder.encode({ ...request, model: "a" }).toString()).toContain("final_answer");
});
