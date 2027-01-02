import { expect, test } from "vitest";
import { scanBenchForPii } from "../../src/bench/benchRedaction.js";
import type { BenchArtifact } from "../../src/bench/benchSchema.js";
import { blendedCostPer1k, lookupModelPrice, MODEL_PRICING, type ModelPrice } from "../../src/product/modelPricing.js";

function scan(...reasons: string[]) {
  // Imported benchmark strings can be unsafe before publication.
  const metrics = { forecastSummary: { reasons, status: "OK" as const } };
  return scanBenchForPii({ metrics } as BenchArtifact);
}

test("short paths are concealed completely and broad free text is never quoted in full", () => {
  const prose = "This fictional review contains a private draft.";
  const result = scan("/tmp/x", prose);
  expect(result.status).toBe("FAIL");
  expect(result.findings).toMatchObject([
    { path: "metrics.forecastSummary.reasons[0]", severity: "HIGH", type: "FILE_PATH_UNIX", snippetRedacted: "<REDACTED>" },
    { path: "metrics.forecastSummary.reasons[1]", severity: "HIGH", type: "FREE_TEXT", snippetRedacted: "This***aft." }
  ]);
  expect(JSON.stringify(result)).not.toContain(prose);
});

test("the text guard starts after 32 characters and a medium finding alone does not block publication", () => {
  const boundary = "a " + "b".repeat(30);
  const result = scan(boundary, "q_" + "c".repeat(80), "a".repeat(80), "z".repeat(80));
  expect(result.status).toBe("PASS");
  expect(result.findings).toMatchObject([{ severity: "MEDIUM", type: "LONG_BASE64", snippetRedacted: "zzzz***zzzz" }]);
  expect(scan(boundary + "b").status).toBe("FAIL");
});

/** One priced row of this file alone, so that a reviewed catalog never changes these answers. */
function priced(row: Partial<ModelPrice>, day: string) {
  const model = "fixture-price";
  MODEL_PRICING[model] = { ...MODEL_PRICING["gpt-4o"]!, inputPer1kTokens: 1, outputPer1kTokens: 3, model, through: undefined,
    successor: undefined, pricingFreshness: "verified", pricingAsOf: "2026-06-01", ...row };
  try { return lookupModelPrice(model, Date.parse(day)); }
  finally { delete MODEL_PRICING[model]; }
}

test("the last UTC day uses the old price and a successor replaces both rates from its first day", () => {
  const ends = { through: "2026-06-30", successor: { effective: "2026-07-02", inputPer1kTokens: 2, outputPer1kTokens: 8,
    cacheReadPer1kTokens: 0.5, cacheWritePer1kTokens: null } };
  const last = priced(ends, "2026-06-30T23:59:59.999Z")!;
  expect(last).toMatchObject({ inputPer1kTokens: 1, outputPer1kTokens: 3 });
  expect(blendedCostPer1k(last)).toBe(2);
  expect(priced(ends, "2026-07-01T12:00:00Z")).toBeNull();
  const next = priced(ends, "2026-07-02T00:00:00Z")!;
  expect(next).toMatchObject({ inputPer1kTokens: 2, outputPer1kTokens: 8, cacheReadPer1kTokens: 0.5 });
  expect(blendedCostPer1k(next)).toBe(5);
  expect(next).not.toHaveProperty("through");
  expect(next).not.toHaveProperty("successor");
  expect(priced({ through: "2026-06-30" }, "2026-07-02T00:00:00Z")).toBeNull();
});

test("a price counts for 90 days after its review, and never before it or without one", () => {
  expect(priced({}, "2026-05-31T23:59:59Z")).toBeNull();
  expect(priced({}, "2026-06-01T00:00:00Z")).not.toBeNull();
  expect(priced({}, "2026-08-30T23:59:59Z")).not.toBeNull();
  expect(priced({}, "2026-08-31T00:00:00Z")).toBeNull();
  expect(priced({ pricingAsOf: null }, "2026-06-01")).toBeNull();
  expect(priced({ pricingFreshness: "indicative-legacy" }, "2026-06-01")).toBeNull();
  expect(lookupModelPrice("constructor", Date.parse("2026-06-01"))).toBeNull();
  expect(lookupModelPrice("gpt-4o", Number.NaN)).toBeNull();
});
