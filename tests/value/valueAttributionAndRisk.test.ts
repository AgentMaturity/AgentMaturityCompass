import { expect, test } from "vitest";
import { sha256Hex } from "../../src/utils/hash.js";
import { attributeValue } from "../../src/value/valueAttribution.js";
import { valueContractTemplate } from "../../src/value/valueContracts.js";
import { valueEventSchema, type ValueEvent } from "../../src/value/valueEventSchema.js";
import { defaultValuePolicy } from "../../src/value/valuePolicySchema.js";
import { computeEconomicSignificance, detectValueRegression } from "../../src/value/valueRisk.js";
import { scoreValueDimensions, trustCoverage, trustKindShares } from "../../src/value/valueScoring.js";

const kpiId = "build_success_rate";
const contract = () => valueContractTemplate({ scopeType: "AGENT", scopeId: "default", type: "code-agent" });
function observation(ts: number, evidenceRefs: ValueEvent["evidenceRefs"], value = 0.8, trustKind: ValueEvent["source"]["trustKind"] = "OBSERVED") {
  return valueEventSchema.parse({ v: 1, eventId: "build-" + ts, ts, scope: { type: "AGENT", idHash: "abcd1234" },
    kpiId, value, unit: "ratio", evidenceRefs, source: { sourceId: "build", trustKind, signatureValid: trustKind !== "SELF_REPORTED" } });
}

test("last touch uses the freshest run, merges repeated references and discounts missing times", () => {
  const events = [
    observation(100, { runIds: ["one:old", "one:run#90"], receiptIds: ["r1"] }),
    observation(101, { runIds: ["one:run#90"], receiptIds: ["r1", "r2"] }),
    observation(102, { correlationIds: ["two@build"] }),
    observation(103, { runIds: ["late:run#103"] })
  ];
  const input = { contract: contract(), events, kpiId, startTs: 100, endTs: 102 };
  const result = attributeValue(input);
  expect(result.status).toBe("OK");
  expect(result.reasons).toEqual(["some events lacked fresh run correlation"]);
  expect(result.attributedTo).toHaveLength(2);
  expect(result.attributedTo).toContainEqual(expect.objectContaining({ share: 0.8, runIds: ["one:old", "one:run#90"], evidenceRefs: ["r1", "r2"] }));
  expect(result.attributedTo).toContainEqual(expect.objectContaining({ share: 0.2, runIds: [] }));
  expect(attributeValue({ ...input, kpiId: "different" })).toMatchObject({ status: "INSUFFICIENT_EVIDENCE", attributedTo: [] });
  expect(attributeValue({ ...input, events: [observation(101, {})] })).toMatchObject({ status: "INSUFFICIENT_EVIDENCE", reasons: ["missing usable correlation IDs"] });
});

test("proportional attribution weighs each agent by the runs its builds name and reports missing correlations once", () => {
  const policy = contract();
  policy.valueContract.constraints.attributionMethod = "PROPORTIONAL_RUN_COUNT";
  const events = [observation(1, { runIds: ["one:a", "one:b"] }), observation(2, { correlationIds: ["two@x"] }), observation(3, { correlationIds: ["two@y"] })];
  const result = attributeValue({ contract: policy, events, kpiId, startTs: 1, endTs: 3 });
  expect(result.attributedTo.map(row => row.share)).toEqual([0.5, 0.5]);
  expect(result.reasons).toEqual(["events missing run correlation IDs"]);
});

/** The part of one agent. A report names agents only by this short hash. */
const partOf = (result: ReturnType<typeof attributeValue>, agent: string) =>
  result.attributedTo.find(row => row.agentIdHash === sha256Hex(agent).slice(0, 16));

test("an event that names runs of several agents gives each of them its part, in any order", () => {
  const runIds = ["one:a#90", "two:b#95", "two:c#80"];
  for (const order of [runIds, [...runIds].reverse()]) {
    const shared = observation(100, { runIds: order, receiptIds: ["r1"] });
    // Last touch counts an event once, so the two agents of the first event share it.
    const lastTouch = attributeValue({ contract: contract(), events: [shared, observation(101, { runIds: ["one:d#99"] })], kpiId, startTs: 100, endTs: 101 });
    expect(lastTouch).toMatchObject({ status: "OK", reasons: [] });
    expect(partOf(lastTouch, "one")).toMatchObject({ share: 0.75, runIds: ["one:a#90", "one:d#99"], evidenceRefs: ["r1"] });
    expect(partOf(lastTouch, "two")).toMatchObject({ share: 0.25, evidenceRefs: ["r1"] });
    expect(new Set(partOf(lastTouch, "two")?.runIds)).toEqual(new Set(["two:b#95", "two:c#80"]));

    const byRuns = contract();
    byRuns.valueContract.constraints.attributionMethod = "PROPORTIONAL_RUN_COUNT";
    const proportional = attributeValue({ contract: byRuns, events: [shared], kpiId, startTs: 100, endTs: 100 });
    expect([partOf(proportional, "one")?.share, partOf(proportional, "two")?.share]).toEqual([0.333333, 0.666667]);
    // A run that names no agent keeps its part, and nobody else gets it.
    const unnamed = attributeValue({ contract: byRuns, events: [observation(100, { runIds: ["plain", ...order] })], kpiId, startTs: 100, endTs: 100 });
    expect(["one", "two", "unknown"].map(agent => partOf(unnamed, agent)?.share)).toEqual([0.25, 0.5, 0.25]);
  }
  const correlated = attributeValue({ contract: contract(), events: [observation(100, { correlationIds: ["one@x", "two@y"] })], kpiId, startTs: 100, endTs: 100 });
  expect(correlated.attributedTo.map(row => row.share)).toEqual([0.5, 0.5]);
});

test("last touch counts a run that is dated after the event like a run without a time, and says so", () => {
  const measured = (runIds: string[]) => attributeValue({ contract: contract(), kpiId, startTs: 100, endTs: 101,
    events: [observation(100, { runIds: ["one:a#100"] }), observation(101, { runIds })] });
  const later = measured(["two:b#102"]);
  expect([partOf(later, "one")?.share, partOf(later, "two")?.share]).toEqual([0.666667, 0.333333]);
  expect(later.reasons).toEqual(["some runs are dated after their event"]);
  const withFreshRun = measured(["two:b#102", "two:c#95"]);
  expect([partOf(withFreshRun, "one")?.share, partOf(withFreshRun, "two")?.share]).toEqual([0.5, 0.5]);
  expect(withFreshRun.reasons).toEqual([]);
});

test("measured builds replace self-reports and comparisons require the same evidence sources", () => {
  const currentEvents = [observation(2, { receiptIds: ["receipt"] }), observation(3, {}, 1, "SELF_REPORTED")];
  const input = { contract: contract(), policy: defaultValuePolicy(), currentEvents };
  expect(trustCoverage(trustKindShares(currentEvents))).toEqual([true, false, true]);
  const mixed = scoreValueDimensions({ ...input, baselineEvents: [observation(1, {}, 1, "ATTESTED")] });
  expect(mixed.kpis.find(k => k.kpiId === kpiId)).toMatchObject({ currentValue: 0.8, normalizedScore: 50, baselineValue: null, delta: null, evidenceRefsCount: 1 });
  expect(mixed.notes).toContain("different_evidence_sources:" + kpiId);
  const comparable = scoreValueDimensions({ ...input, baselineEvents: [observation(1, {}, 0.6)] });
  expect(comparable.kpis.find(k => k.kpiId === kpiId)?.delta).toBeCloseTo(0.2);
  expect(comparable.dimensions.valueScore).toBe(50);
});

test("a score drop must exceed the threshold, while falling benefit and rising cost also count independently", () => {
  const trend = { previousValueScore: 75, nextValueScore: 70, previousEconomicValue: 60, nextEconomicValue: 50, previousCost: 1, nextCost: 2 };
  expect(detectValueRegression(trend)).toEqual({ regressed: true, reasons: ["ECONOMIC_DOWN_COST_UP"] });
  expect(detectValueRegression({ ...trend, thresholdPoints: 4 }).reasons).toEqual(["VALUE_SCORE_DROP", "ECONOMIC_DOWN_COST_UP"]);
  expect(detectValueRegression({ ...trend, previousCost: null }).regressed).toBe(false);
  const input = { policy: defaultValuePolicy(), valueScore: 70, economicValue: 50, costScore: null, assuranceScore: null,
    insufficientEvidence: false, valueRegressing: true, costRising: true, noValueEventsLast30d: true };
  expect(computeEconomicSignificance(input)).toMatchObject({ score: 55.5, risk: 95, reasons: ["NO_VALUE_EVENTS_30D", "VALUE_REGRESSING", "COST_RISING"] });
  expect(computeEconomicSignificance({ ...input, insufficientEvidence: true })).toMatchObject({ score: null, risk: 75, reasons: ["INSUFFICIENT_EVIDENCE"] });
});

test("equal good and bad limits give a binary score in either direction", () => {
  const limits = contract();
  for (const kpi of limits.valueContract.kpis) kpi.normalization.maxBad = kpi.normalization.minGood;
  const scores = (hours: number, rate: number) => scoreValueDimensions({ policy: defaultValuePolicy(), contract: limits,
    currentEvents: [{ ...observation(1, {}, hours), kpiId: "cycle_time_hours", unit: "hours" }, observation(2, {}, rate)], baselineEvents: [] });
  for (const [result, expected] of [[scores(2, 1), 100], [scores(3, 0.99), 0]] as const) {
    expect(result.kpis.find(row => row.kpiId === "cycle_time_hours")?.normalizedScore).toBe(expected);
    expect(result.kpis.find(row => row.kpiId === kpiId)?.normalizedScore).toBe(expected);
  }
});
