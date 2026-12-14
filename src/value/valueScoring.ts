import { mean } from "../experiments/stats.js";
import type { ValueContract } from "./valueContracts.js";
import type { ValuePolicy } from "./valuePolicySchema.js";
import type { ValueEvent } from "./valueEventSchema.js";

export interface ValueKpiScore {
  kpiId: string;
  normalizedScore: number | null;
  baselineValue: number | null;
  currentValue: number | null;
  delta: number | null;
  /** Shares of the KPI's events by trust kind; null with no events (not measured). */
  trustKindSummary: TrustKindShares;
  baselineTrustKindSummary: TrustKindShares;
  evidenceRefsCount: number;
}

export interface ValueScoreOutput {
  kpis: ValueKpiScore[];
  dimensions: {
    emotional: number | null;
    functional: number | null;
    economic: number | null;
    brand: number | null;
    lifetime: number | null;
    valueScore: number | null;
  };
  notes: string[];
}

function clamp01(value: number): number {
  if (!Number.isFinite(value)) {
    return 0;
  }
  return Math.min(1, Math.max(0, value));
}

function clamp100(value: number): number {
  if (!Number.isFinite(value)) {
    return 0;
  }
  return Math.min(100, Math.max(0, value));
}

function average(values: number[]): number | null {
  return values.length === 0 ? null : mean(values);
}

function normalizeScore(params: {
  direction: "LOWER_IS_BETTER" | "HIGHER_IS_BETTER";
  value: number;
  minGood: number;
  maxBad: number;
}): number {
  if (params.direction === "LOWER_IS_BETTER") {
    const denom = params.maxBad - params.minGood;
    if (Math.abs(denom) < 1e-9) {
      return params.value <= params.minGood ? 100 : 0;
    }
    return clamp100(((params.maxBad - params.value) / denom) * 100);
  }
  const denom = params.minGood - params.maxBad;
  if (Math.abs(denom) < 1e-9) {
    return params.value >= params.minGood ? 100 : 0;
  }
  return clamp100(((params.value - params.maxBad) / denom) * 100);
}

export interface TrustKindShares {
  observed: number | null;
  attested: number | null;
  selfReported: number | null;
}

/** Event shares by trust kind; with no events nothing was measured, so every share is null, never 0. */
export function trustKindShares(events: Array<{ source: { trustKind: "OBSERVED" | "ATTESTED" | "SELF_REPORTED" } }>): TrustKindShares {
  if (events.length === 0) {
    return { observed: null, attested: null, selfReported: null };
  }
  const observed = events.filter((event) => event.source.trustKind === "OBSERVED").length;
  const attested = events.filter((event) => event.source.trustKind === "ATTESTED").length;
  const self = events.filter((event) => event.source.trustKind === "SELF_REPORTED").length;
  return {
    observed: Number((observed / events.length).toFixed(6)),
    attested: Number((attested / events.length).toFixed(6)),
    selfReported: Number((self / events.length).toFixed(6))
  };
}

/** A change in who supplied the evidence can change a KPI independently of performance. */
export function trustCoverage(shares: TrustKindShares): boolean[] {
  return [shares.observed, shares.attested, shares.selfReported].map(value => (value ?? 0) > 0);
}

/** Preserve imported claims in history without averaging them into actual measurements. */
export function eligibleValueEvents(policy: ValuePolicy, events: ValueEvent[]): ValueEvent[] {
  const measured = new Set(events.filter(row => row.source.trustKind !== "SELF_REPORTED").map(row => row.kpiId));
  return events.filter(row => row.source.trustKind !== "SELF_REPORTED" ||
    (policy.valuePolicy.allowSelfReportedInputs && row.kpiId !== "cost_usd" && !measured.has(row.kpiId)));
}

export function scoreValueDimensions(params: {
  contract: ValueContract;
  policy: ValuePolicy;
  currentEvents: ValueEvent[];
  baselineEvents: ValueEvent[];
}): ValueScoreOutput {
  const kpis: ValueKpiScore[] = [];
  const notes: string[] = [];
  const dimensionBuckets: Record<"emotional" | "functional" | "economic" | "brand" | "lifetime", Array<{ score: number; weight: number }>> = {
    emotional: [],
    functional: [],
    economic: [],
    brand: [],
    lifetime: []
  };

  const currentRows = eligibleValueEvents(params.policy, params.currentEvents);
  const previousRows = eligibleValueEvents(params.policy, params.baselineEvents);
  for (const kpi of params.contract.valueContract.kpis) {
    const current = currentRows.filter((event) => event.kpiId === kpi.kpiId);
    const baseline = previousRows.filter((event) => event.kpiId === kpi.kpiId);
    const currentValue = average(current.map((event) => event.value));
    const summary = trustKindShares(current);
    const baselineTrustKindSummary = trustKindShares(baseline);
    const comparable = trustCoverage(summary).join() === trustCoverage(baselineTrustKindSummary).join();
    const baselineValue = comparable ? average(baseline.map((event) => event.value)) : null;
    if (current.length && baseline.length && !comparable) notes.push("different_evidence_sources:" + kpi.kpiId);
    const normalizedScore =
      currentValue === null
        ? null
        : Number(
            normalizeScore({
              direction: kpi.direction,
              value: currentValue,
              minGood: kpi.normalization.minGood,
              maxBad: kpi.normalization.maxBad
            }).toFixed(6)
          );

    const delta =
      currentValue !== null && baselineValue !== null
        ? currentValue - baselineValue
        : null;

    kpis.push({
      kpiId: kpi.kpiId,
      normalizedScore,
      baselineValue,
      currentValue,
      delta,
      trustKindSummary: summary,
      baselineTrustKindSummary,
      evidenceRefsCount: current.reduce((sum, event) => sum + (event.evidenceRefs.eventHashes?.length ?? 0) + (event.evidenceRefs.receiptIds?.length ?? 0), 0)
    });

    if (normalizedScore === null) {
      notes.push(`missing_events:${kpi.kpiId}`);
      continue;
    }

    const pureSelfReported = summary.observed === 0 && summary.attested === 0 && (summary.selfReported ?? 0) > 0;
    for (const dim of ["emotional", "functional", "economic", "brand", "lifetime"] as const) {
      const weight = kpi.valueDimensionImpacts[dim];
      if (weight <= 0) {
        continue;
      }
      if (dim === "economic" && params.contract.valueContract.constraints.forbidSelfReportedToAffectEconomicValue && pureSelfReported) {
        notes.push(`self_reported_excluded:economic:${kpi.kpiId}`);
        continue;
      }
      dimensionBuckets[dim].push({
        score: normalizedScore,
        weight
      });
    }
  }

  const dimensionScore = (bucket: Array<{ score: number; weight: number }>): number | null => {
    const weightSum = bucket.reduce((sum, row) => sum + row.weight, 0);
    if (weightSum <= 0) {
      return null;
    }
    const value = bucket.reduce((sum, row) => sum + row.score * row.weight, 0) / weightSum;
    return Number(clamp100(value).toFixed(6));
  };

  const emotional = dimensionScore(dimensionBuckets.emotional);
  const functional = dimensionScore(dimensionBuckets.functional);
  const economic = dimensionScore(dimensionBuckets.economic);
  const brand = dimensionScore(dimensionBuckets.brand);
  const lifetime = dimensionScore(dimensionBuckets.lifetime);

  const weights = params.policy.valuePolicy.formulas.dimensionWeights;
  const weightedParts: Array<{ value: number; weight: number }> = [];
  if (emotional !== null) weightedParts.push({ value: emotional, weight: weights.emotional });
  if (functional !== null) weightedParts.push({ value: functional, weight: weights.functional });
  if (economic !== null) weightedParts.push({ value: economic, weight: weights.economic });
  if (brand !== null) weightedParts.push({ value: brand, weight: weights.brand });
  if (lifetime !== null) weightedParts.push({ value: lifetime, weight: weights.lifetime });
  const weightTotal = weightedParts.reduce((sum, row) => sum + row.weight, 0);
  const valueScore =
    weightTotal > 0
      ? Number(
          clamp100(weightedParts.reduce((sum, row) => sum + row.value * row.weight, 0) / weightTotal).toFixed(6)
        )
      : null;

  // Only KPIs with events measured an observed share; one with no events is not a measured 0.
  const measuredShares = kpis.flatMap((row) => row.trustKindSummary.observed === null ? [] : [row.trustKindSummary.observed]);
  if (measuredShares.length === 0) {
    notes.push("observed_share_not_measured");
  } else if (clamp01(mean(measuredShares)) < params.policy.valuePolicy.evidenceGates.minObservedShareForStrongClaims) {
    notes.push("observed_share_low_for_strong_claims");
  }

  return {
    kpis,
    dimensions: {
      emotional,
      functional,
      economic,
      brand,
      lifetime,
      valueScore
    },
    notes: [...new Set(notes)]
  };
}
