import { createModelMetadataSnapshot } from "../llm/modelCatalog.js";
import type { ModelRates } from "../product/modelPricing.js";

const protocols = new Map([
  ["openai", "openai-chat-completions"], ["openai-responses", "openai-responses"],
  ["anthropic", "anthropic-messages"], ["gemini", "gemini-generate-content"], ["deepseek", "deepseek-chat-completions"]
]);

/** Standard API rates for comparison. Plan usage, negotiated discounts and surcharges are separate. */
export function trialPrice(provider: string, model: string, now = Date.now()) {
  const protocol = protocols.get(provider);
  const snapshot = protocol && createModelMetadataSnapshot(provider, protocol, model, now);
  if (!snapshot) return { status: "unknown", reason: "no-exact-rate" } as const;
  const price = snapshot.pricing;
  if (!price?.source || !price.asOf) return { status: "unknown", reason: "no-current-rate" } as const;
  const quote = (rate: ModelRates) => ({ inputPer1kTokens: rate.inputPer1kTokens, outputPer1kTokens: rate.outputPer1kTokens });
  const rates = price.tiers ? price.tiers.map(tier => ({ ...quote(tier), upToInputTokens: tier.upToInputTokens }))
    : price.peak ? [{ ...quote(price), period: "off-peak" }, { ...quote(price.peak), period: "peak" }]
    : [quote(price)];
  return { status: "listed", currency: price.currency, unit: price.unit, asOf: price.asOf, source: price.source, rates,
    catalogDigest: snapshot.digest } as const;
}
