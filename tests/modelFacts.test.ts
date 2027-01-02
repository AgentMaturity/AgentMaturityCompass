import { expect, test } from "vitest";
import { factsOf } from "../src/llm/modelFacts.js";
import { MODEL_PRICING } from "../src/product/modelPricing.js";

const row = MODEL_PRICING["claude-opus-5-5"]!, checked = Date.parse(row.pricingAsOf!), DAY = 86_400_000;

test("a known model has a price for a million tokens and for a long answer, with its date and its page", () => {
  expect(factsOf("anthropic", "claude-opus-5-5", null, checked)).toEqual({ reads: row.contextWindow, cost: {
    reads: row.inputPer1kTokens * 1000, writes: row.outputPer1kTokens * 1000,
    longAnswer: expect.closeTo((row.inputPer1kTokens * 2 + row.outputPer1kTokens) * 100, 5), more: null, asOf: row.pricingAsOf, source: row.pricingSource } });
});

test("where a company has two prices the long answer takes the higher one that fits it, and the other one is named", () => {
  const busy = MODEL_PRICING["deepseek-flash"]!, long = MODEL_PRICING["claude-haiku-5-5"]!;
  expect(factsOf("deepseek", "deepseek-flash", null, checked).cost).toMatchObject({ reads: busy.inputPer1kTokens * 1000, more: "busy",
    longAnswer: expect.closeTo((busy.peak!.inputPer1kTokens! * 2 + busy.peak!.outputPer1kTokens!) * 100, 5) });
  expect(factsOf("anthropic", "claude-haiku-5-5", null, checked).cost).toMatchObject({ more: "long", longAnswer: expect.closeTo((long.inputPer1kTokens * 2 + long.outputPer1kTokens) * 100, 5) });
});

test("AMC guesses nothing: an unknown model, another company and a program on this computer have no price", () => {
  for (const [provider, model] of [["anthropic", "claude-new"], ["openrouter", "claude-opus-5-5"], ["ollama", "claude-opus-5-5"], ["together", "m"]] as const)
    expect(factsOf(provider, model, null, checked)).toEqual({ reads: null, cost: null });
  expect(factsOf("groq", "m", 131072).reads).toBe(131072);
});

test("a price is shown for 90 days and then no more; a price that ended is not called old", () => {
  expect(factsOf("anthropic", "claude-opus-5-5", null, checked + 90 * DAY).cost).toMatchObject({ reads: 4 });
  expect(factsOf("anthropic", "claude-opus-5-5", null, checked + 91 * DAY)).toEqual({ reads: row.contextWindow, cost: "old" });
  const ended = Date.parse(MODEL_PRICING["gpt-4o"]!.through!) + DAY;
  expect(factsOf("openai", "gpt-4o", null, ended).cost).toBeNull();
});
