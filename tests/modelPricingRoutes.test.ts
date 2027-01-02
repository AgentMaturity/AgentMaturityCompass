import { expect, it } from "vitest";
import { canonicalize } from "../src/utils/json.js";
import { sha256Hex } from "../src/utils/hash.js";
import { estimateNativeUsage } from "../src/budgets/nativeCostProjection.js";
import { createModelMetadataSnapshot, listModelMetadata, parseModelMetadataSnapshot } from "../src/llm/modelCatalog.js";
import { trialPrice } from "../src/a4/trialPrice.js";
import { CostLatencyRouter } from "../src/product/costLatencyRouter.js";
import { MODEL_PRICING } from "../src/product/modelPricing.js";
import { estimateCost } from "../src/product/toolCostEstimator.js";
import { decemberPriceFixtures } from "./helpers/pricingClock.js";

decemberPriceFixtures();

const usage = (inputTokens: number, outputTokens: number, cacheReadTokens = 0, cacheWriteTokens = 0) =>
  ({ reported: true, complete: true, inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens });

it("quotes exact native protocols while refusing a shared name on an unrelated route", () => {
  for (const [provider, protocol, model, perThousandInAndOut] of [
    ["openai-responses", "openai-responses", "gpt-5.4-mini", 0.00525],
    ["anthropic", "anthropic-messages", "claude-sonnet-4-6", 0.018],
    ["anthropic", "anthropic-messages", "claude-sonnet-5-5", 0.012],
    ["anthropic", "anthropic-messages", "claude-opus-5-5", 0.024],
    ["gemini", "gemini-generate-content", "models/gemini-3.8-flash", 0.0045]
  ] as const) {
    const pin = createModelMetadataSnapshot(provider, protocol, model);
    expect(pin?.pricing?.freshness, model).toBe("verified");
    const cost = estimateNativeUsage(pin, usage(1000, 1000));
    expect(cost.estimateComplete, model).toBe(true);
    expect(cost.estimatedCostUsd, model).toBeCloseTo(perThousandInAndOut, 10);
    expect(createModelMetadataSnapshot("unrelated", protocol, model)).toBeNull();
  }
  expect(createModelMetadataSnapshot("chatgpt", "openai-responses", "gpt-5.4-mini")).toBeNull();
});

it("includes read and write cache tokens in Haiku's inclusive prompt boundary without guessing write TTL", () => {
  const pin = createModelMetadataSnapshot("anthropic", "anthropic-messages", "claude-haiku-5-5");
  const low = estimateNativeUsage(pin, usage(99000, 1000, 1000));
  expect(low.estimatedCostUsd).toBeCloseTo(0.00990 + 0.00050 + 0.00001, 10);
  expect(estimateNativeUsage(pin, usage(99001, 1000, 1000)).estimatedCostUsd).toBeCloseTo(0.0495005 + 0.00250 + 0.00005, 10);
  expect(estimateNativeUsage(pin, usage(99000, 1000, 1000, 2))).toMatchObject({
    estimateComplete: false, missingComponents: ["cacheWritePer1kTokens"]
  });
  expect(estimateCost("search", { query: "x".repeat(410000) }, "claude-haiku-5-5").estimatedCost).toBeGreaterThan(0.05);
});

it("does not choose a DeepSeek tariff without the provider billing interval", () => {
  const pin = createModelMetadataSnapshot("deepseek", "deepseek-chat-completions", "deepseek-flash");
  expect(pin?.pricing).toMatchObject({ inputPer1kTokens: 0.00015, outputPer1kTokens: 0.0006,
    peak: { inputPer1kTokens: 0.0003, outputPer1kTokens: 0.0012, cacheReadPer1kTokens: 0.000006 } });
  expect(estimateNativeUsage(pin, usage(1000, 1000))).toMatchObject({
    estimateComplete: false, estimatedCostUsd: null, missingComponents: ["billing-period"],
    estimatedRangeUsd: { low: expect.closeTo(0.00075, 12), high: expect.closeTo(0.0015, 12) }
  });
  expect(estimateCost("search", {}, "deepseek-flash").estimatedCost).toBeNull();
});

it("excludes retired estimates from fresh selections and still reads old signed payloads independently", () => {
  expect(Object.values(MODEL_PRICING).every(row => row.pricingFreshness === "verified")).toBe(true);
  const legacy = createModelMetadataSnapshot("anthropic", "anthropic-messages", "claude-sonnet-4-20250514");
  expect(legacy).toMatchObject({ contextWindowTokens: 200000, pricing: null });
  expect(parseModelMetadataSnapshot(legacy)).toEqual(legacy);
  expect(estimateCost("search", {}, "claude-sonnet-4-20250514")).toMatchObject({ estimatedCost: null, reason: "model-price-unavailable" });
  expect(listModelMetadata("google", "gemini-generate-content").map(row => row.model)).not.toContain("gemini-flash");
});

it("selects a dated listing at review and preserves the original rates in reconstruction", () => {
  const before = Date.parse("2026-12-31T23:59:59.999Z"), after = before + 1;
  const original = createModelMetadataSnapshot("google", "gemini-generate-content", "gemini-3.8-flash", before);
  expect(trialPrice("gemini", "gemini-3.8-flash", after)).toMatchObject({
    rates: [{ inputPer1kTokens: 0.0015, outputPer1kTokens: 0.0075 }] });
  expect(parseModelMetadataSnapshot(original)?.pricing?.inputPer1kTokens).toBe(0.00075);
  expect(trialPrice("openai", "gpt-4o", Date.parse("2027-01-14T00:00Z"))).toEqual({ status: "unknown", reason: "no-current-rate" });
  expect(trialPrice("openai", "gpt-5.4-mini", Date.parse("2027-04-14T00:00Z"))).toEqual({ status: "unknown", reason: "no-current-rate" });
  expect(trialPrice("openai", "gpt-5.4-mini", Date.parse("2026-11-14T00:00Z"))).toEqual({ status: "unknown", reason: "no-current-rate" });
  expect(() => new CostLatencyRouter().route("describe", 0)).toThrow(/limits/);
});

it("computes a range for DeepSeek's native hit and miss counters with no separate write counter", async () => {
  const { deepseekUsage } = await import("../src/llm/providers/deepseekUsage.js");
  const pin = createModelMetadataSnapshot("deepseek", "deepseek-chat-completions", "deepseek-v4-pro");
  const counters = deepseekUsage({ prompt_tokens: 1000, completion_tokens: 1000, prompt_cache_hit_tokens: 100, prompt_cache_miss_tokens: 900 });
  const summary = estimateNativeUsage(pin, { reported: true, complete: true, ...counters });
  expect(summary.estimatedRangeUsd).toEqual({ low: expect.closeTo(0.0025762, 10), high: expect.closeTo(0.0051524, 10) });
  expect(summary.missingComponents).toEqual(["billing-period"]);
  const { digest: _digest, ...earlier } = structuredClone(pin!);
  Reflect.deleteProperty(earlier.pricing!, "inputAccounting");
  const legacy = { ...earlier, digest: sha256Hex(canonicalize(earlier)) };
  expect(parseModelMetadataSnapshot(legacy)).not.toBeNull();
  expect(estimateNativeUsage(legacy, { reported: true, complete: true, ...counters }).estimatedRangeUsd).toEqual(summary.estimatedRangeUsd);
  expect(estimateNativeUsage(pin, { reported: true, complete: true, ...counters, cacheReadTokens: null }).estimatedRangeUsd).toBeUndefined();
  expect(estimateNativeUsage(pin, { reported: true, complete: true, ...counters, cacheWriteTokens: 3 }).estimatedRangeUsd).toBeUndefined();
});

it("refreshes an offline router across price cutoffs without changing earlier decisions", async () => {
  const { ModelRouter } = await import("../src/ops/modelRouter.js");
  const { vi } = await import("vitest");
  const clock = vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-12-14T10:00Z"));
  try {
    const router = new ModelRouter();
    const cheapest = { strategy: "cheapest" as const, requiredCapabilities: [] };
    const first = router.route(cheapest)!;
    expect(first.selectedModel.id).toBe("gpt-4o-mini");
    clock.mockReturnValue(Date.parse("2027-01-14T10:00Z"));
    const second = router.route(cheapest)!;
    expect(second.selectedModel.id).not.toMatch(/^gpt-4o/);
    expect(router.listModels().find(model => model.id === "gpt-4o-mini")?.inputCostPer1K).toBeNull();
    expect(new ModelRouter().getAllModels().find(model => model.id === "gpt-4o-mini")?.inputCostPer1K).toBeNull();
    expect(first.selectedModel.inputCostPer1K).toBe(0.00015);
    expect(first.selectedProvider.models.find(row => row.id === "gpt-4o-mini")?.inputCostPer1K).toBe(0.00015);
    const comparison = new CostLatencyRouter().route("summarize");
    expect(comparison.profile.model).not.toMatch(/^gpt-4o/);
    expect(comparison.profile.estimatedLatencyMs).toBeNull();
    expect(comparison.rationale).toMatch(/price/i);
  } finally { clock.mockRestore(); }
});

it("prices uncached and cache-read tokens from native formats where no extra write fee applies", async () => {
  const { geminiUsage } = await import("../src/llm/providers/geminiUsage.js");
  const { responseUsage } = await import("../src/llm/providers/openaiResponsesAdapter.js");
  for (const [provider, protocol, model, counts, expected] of [
    ["gemini", "gemini-generate-content", "gemini-3.8-flash",
      geminiUsage({ promptTokenCount: 1000, candidatesTokenCount: 1000, cachedContentTokenCount: 200, totalTokenCount: 2000 }), 0.004365],
    ["openai-responses", "openai-responses", "gpt-5.4-mini",
      responseUsage({ input_tokens: 1000, output_tokens: 1000, input_tokens_details: { cached_tokens: 200 } }), 0.005115]
  ] as const) {
    const pin = createModelMetadataSnapshot(provider, protocol, model, Date.parse("2026-12-14"));
    expect(counts).not.toHaveProperty("cacheWriteTokens");
    const reported = { ...counts, reported: true, complete: true };
    expect(estimateNativeUsage(pin, reported)).toMatchObject({ estimateComplete: true, estimatedCostUsd: expect.closeTo(expected, 10) });
    expect(estimateNativeUsage(pin, { ...reported, cacheReadTokens: null }).estimateComplete).toBe(false);
  }
});
