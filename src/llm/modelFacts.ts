/**
 * What AMC knows about a model besides its name: how much it reads at once, and what it costs. The prices come from AMC's
 * own dated list. AMC guesses nothing: it says null where it does not know, and shows no price that is too old.
 */
import { trialPrice } from "../a4/trialPrice.js";
import { MODEL_PRICING } from "../product/modelPricing.js";
import { companyListFor } from "./companyModels.js";
import { createModelMetadataSnapshot } from "./modelCatalog.js";

/** What "a long answer" means where AMC names its price: tokens that go in, and tokens that come out. */
const LONG_ANSWER = { reads: 2000, writes: 1000 } as const;
const OLD_AFTER_DAYS = 90, DAY_MS = 86_400_000;

interface ModelCost {
  /** US dollars for a million tokens. */
  readonly reads: number;
  readonly writes: number;
  /** US cents for a long answer, at the higher price when the company has two. */
  readonly longAnswer: number;
  /** When the company asks for more than that: for very long texts, or in its busy hours. */
  readonly more: "long" | "busy" | null;
  /** The day AMC checked it, and the page where it stands. */
  readonly asOf: string;
  readonly source: string;
}
export interface ModelFacts {
  /** How many tokens the model reads at once. */
  readonly reads: number | null;
  /** "old": AMC has a price and checked it too long ago to show it. */
  readonly cost: ModelCost | "old" | null;
}

/** Without the crumbs of a sum in floating point. */
const tidy = (value: number): number => Number(value.toPrecision(6));

function costOf(provider: string, model: string, now: number): ModelFacts["cost"] {
  const price = trialPrice(provider, model, now);
  if (price.status === "listed") {
    const [usual] = price.rates;
    if (usual === undefined || usual.inputPer1kTokens === null || usual.outputPer1kTokens === null) return null;
    const busy = price.rates.find((rate) => "period" in rate && rate.period === "peak");
    const asked = busy ?? usual;
    return { reads: tidy(usual.inputPer1kTokens * 1000), writes: tidy(usual.outputPer1kTokens * 1000),
      longAnswer: tidy(((asked.inputPer1kTokens ?? 0) * LONG_ANSWER.reads + (asked.outputPer1kTokens ?? 0) * LONG_ANSWER.writes) / 10),
      more: busy !== undefined ? "busy" : price.rates.length > 1 ? "long" : null, asOf: price.asOf, source: price.source };
  }
  const checked = price.reason === "no-current-rate" && Object.hasOwn(MODEL_PRICING, model) ? Date.parse(MODEL_PRICING[model]!.pricingAsOf ?? "") : Number.NaN;
  return now - checked >= (OLD_AFTER_DAYS + 1) * DAY_MS ? "old" : null;
}

/** Every AI of this company whose price AMC knows today. It asks nobody. */
export const listedCosts = (provider: string, now = Date.now()): Record<string, ModelCost> => Object.fromEntries(Object.keys(MODEL_PRICING).flatMap((model) => {
  const cost = costOf(provider, model, now);
  return cost === null || cost === "old" ? [] : [[model, cost]];
}));

/** `reads`: what the company itself says, which wins over AMC's list. */
export function factsOf(provider: string, model: string, reads: number | null = null, now = Date.now()): ModelFacts {
  const protocol = companyListFor(provider)?.protocols[0];
  const known = protocol === undefined ? null : createModelMetadataSnapshot(provider, protocol, model, now);
  return { reads: reads ?? known?.contextWindowTokens ?? null, cost: costOf(provider, model, now) };
}
