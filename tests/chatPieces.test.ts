import { expect, test } from "vitest";
import { chatPieces } from "../src/llm/providers/chatThinking.js";
import { StreamFit } from "../src/llm/adapter/streamFit.js";

test("a streamed answer separates thoughts, removes empty pieces and refuses unrecognized content", () => {
  expect(chatPieces(null)).toEqual([]);
  expect(chatPieces({ reasoning_content: "one", reasoning: "one", content: "" })).toEqual([{ kind: "thinking", text: "one" }]);
  const thought = { type: "thinking", thinking: [{ type: "text", text: "why" }] };
  expect(chatPieces({ content: [thought, { type: "text", text: "answer" }] })).toEqual([
    { kind: "thinking", text: "why" }, { kind: "text", text: "answer" }
  ]);
  for (const content of [42, [null], [{ type: "thinking", thinking: [thought] }]]) {
    expect(() => chatPieces({ content })).toThrow(/cannot read/);
  }
});

test("a cut in a multibyte answer has a consistent block and a length finish", () => {
  const fit = new StreamFit(4);
  const part = { type: "text-delta" as const, index: 0, text: "abc" };
  expect(fit.fit(part)).toEqual(part);
  expect(fit.fit({ ...part, text: "é" })).toMatchObject({ text: "" });
  expect(fit.fit(part)).toBeNull();
  expect(fit.fit({ type: "block-end", index: 0, block: { kind: "text", text: "abcéabc" } })).toMatchObject({ block: { text: "abc" } });
  expect(fit.fit({ type: "finish", reason: { kind: "stop" } })).toMatchObject({ reason: { kind: "max_tokens" } });
});

test("a cut in thinking leaves room for the visible answer", () => {
  const fit = new StreamFit(100);
  const text = "x".repeat(120);
  const kept = fit.fit({ type: "thinking-delta", index: 0, text });
  expect(kept).toMatchObject({ text: expect.stringContaining("too long") });
  expect(fit.fit({ type: "block-end", index: 0, block: { kind: "thinking", text } })).toMatchObject({ block: { text: expect.stringContaining("too long") } });
  expect(fit.fit({ type: "text-delta", index: 1, text: "ok" })).toMatchObject({ text: "ok" });
  expect(fit.fit({ type: "finish", reason: { kind: "stop" } })).toMatchObject({ reason: { kind: "stop" } });
});
