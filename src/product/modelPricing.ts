import catalog from "./modelPricing.catalog.json" with { type: "json" };
/**
 * Indicative model pricing — a single source for the product cost estimators.
 *
 * INDICATIVE, NOT BILLING DATA. These figures are hand-maintained, dated, and
 * will drift from what a provider actually charges. Two tables previously
 * existed and disagreed with each other about the same model (gpt-4o was listed
 * at a blended 0.005 in one and 0.0025 input / 0.01 output in the other), so a
 * caller's estimate depended on which module it happened to reach.
 *
 * Use these for relative comparison between models, never to predict a bill.
 */

/** Legacy review date; per-model provenance records any later review. */
export const MODEL_PRICING_AS_OF = catalog.legacyReviewDate;
export const MODEL_PRICING_REVIEWED_ON = catalog.reviewDate;
export const LEGACY_CONTEXTS: Readonly<Record<string, { providerId: string; protocol: string; contextWindow: number }>> = catalog.legacyContexts;

type ModelCatalogFreshness = "indicative-legacy" | "verified" | "unknown";
type ModelModality = "text" | "image" | "audio" | "video";
interface ModelModalities {
  readonly input: readonly ModelModality[];
  readonly output: readonly ModelModality[];
}
export interface ModelRates {
  readonly inputPer1kTokens: number | null;
  readonly outputPer1kTokens: number | null;
  readonly cacheReadPer1kTokens: number | null;
  readonly cacheWritePer1kTokens: number | null;
}

interface ModelPriceTier extends ModelRates {
  /** Inclusive prompt-token ceiling. The last tier has no ceiling (null). */
  readonly upToInputTokens: number | null;
}

export interface ModelPrice extends ModelRates {
  /** Inclusive UTC day. Without a successor, the listing ends. */
  through?: string;
  successor?: ModelRates & { effective: string; inputPer1kTokens: number; outputPer1kTokens: number };
  peak?: ModelRates;
  /** The native usage splits the entire prompt between cached reads and ordinary input. */
  inputAccounting?: "uncached-and-read";
  model: string;
  inputPer1kTokens: number;
  outputPer1kTokens: number;
  contextWindow: number;
  /** Rough end-to-end latency for a short completion, for routing heuristics. */
  typicalLatencyMs: number | null;
  /** Relative capability, 0-1, for routing heuristics only. */
  qualityScore: number | null;
  providerId: string | null;
  /** Primary native protocol; the catalog declares any alternate protocol explicitly. */
  protocol: string | null;
  cacheReadPer1kTokens: number | null;
  cacheWritePer1kTokens: number | null;
  pricingSource: string | null;
  pricingAsOf: string | null;
  pricingFreshness: ModelCatalogFreshness | null;
  tiers: readonly ModelPriceTier[] | null;
  maxOutputTokens: number | null;
  modalities: ModelModalities | null;
  reasoning: boolean | null;
}

// The release gate checks these exact rates against a separately pinned Ed25519 signature.
export const MODEL_PRICING = catalog.models as Record<string, ModelPrice>;

/**
 * Blended per-1k cost assuming a 50/50 input-output split.
 *
 * Routing heuristics want one number; anything reporting money to a user should
 * use the input and output rates separately.
 */
export function blendedCostPer1k(price: ModelPrice): number {
  return (price.inputPer1kTokens + price.outputPer1kTokens) / 2;
}

/** Looks up a model, returning null rather than guessing at an unknown one. */
export function lookupModelPrice(model: string, now = Date.now()): ModelPrice | null {
  if (!Object.hasOwn(MODEL_PRICING, model) || !Number.isFinite(now)) return null;
  const row = MODEL_PRICING[model]!;
  const days = Math.floor((now - Date.parse(row.pricingAsOf ?? "")) / 86400000);
  if (!(days >= 0 && days <= 90) || row.pricingFreshness !== "verified") return null;
  const today = new Date(now).toISOString().slice(0, 10);
  if (!row.through || today <= row.through) return row;
  const { through: _end, successor, inputAccounting, ...base } = row;
  if (!successor || today < successor.effective) return null;
  const { effective: _start, ...rates } = successor;
  // Where writing to the cache costs extra, a cost without the count of those writes would be too low.
  return { ...base, ...rates, ...(inputAccounting && rates.cacheWritePer1kTokens === null ? { inputAccounting } : {}) };
}
