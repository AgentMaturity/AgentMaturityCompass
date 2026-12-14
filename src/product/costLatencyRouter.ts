import { MODEL_PRICING, blendedCostPer1k, lookupModelPrice } from './modelPricing.js';
/**
 * Cost/latency routing — routes tasks to optimal model profiles.
 */

export interface RoutingProfile {
  name: string;
  model: string;
  estimatedCostPer1k: number;
  estimatedLatencyMs: number | null;
  qualityScore: number | null;
}

export interface RouteResult {
  profile: RoutingProfile;
  rationale: string;
}

// Derived from the shared pricing table so routing and cost estimation cannot
// disagree about the same model. See src/product/modelPricing.ts.
function availableProfiles(): RoutingProfile[] {
  return Object.keys(MODEL_PRICING).flatMap(model => {
    const price = lookupModelPrice(model);
    if (!price || price.tiers || price.peak) return [];
    return [{ name: model, model, estimatedCostPer1k: blendedCostPer1k(price),
      estimatedLatencyMs: price.typicalLatencyMs, qualityScore: price.qualityScore }];
  });
}

export class CostLatencyRouter {
  private profiles: RoutingProfile[] = [];

  route(taskType: string, maxCost?: number, maxLatency?: number): RouteResult {
    let eligible = [...availableProfiles(), ...this.profiles];
    if (maxCost !== undefined) eligible = eligible.filter(p => p.estimatedCostPer1k <= maxCost);
    if (maxLatency !== undefined) eligible = eligible.filter(p => p.estimatedLatencyMs !== null && p.estimatedLatencyMs <= maxLatency);
    if (eligible.length === 0) throw new Error("No listed model meets the cost and latency limits");

    const ranked = eligible.filter(p => p.qualityScore !== null);
    if (ranked.length === 0) {
      const profile = eligible.sort((a, b) => a.estimatedCostPer1k - b.estimatedCostPer1k)[0]!;
      return { profile, rationale: `Lowest blended price for ${taskType}. No quality ranking is available.` };
    }
    const chosen = ranked.sort((a, b) => (b.qualityScore! / b.estimatedCostPer1k) - (a.qualityScore! / a.estimatedCostPer1k))[0]!;
    return { profile: chosen, rationale: `Best value for ${taskType}: ${chosen.name}` };
  }

  addProfile(profile: RoutingProfile): void {
    this.profiles.push(profile);
  }
}
