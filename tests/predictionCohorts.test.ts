import { describe, it, expect } from "vitest";
import { predictionCohortReport } from "../src/monitoring/predictionCohorts.js";
const ident = { project: "support", model: "routing", version: "r1" };
const p = (
  id: string,
  at: number,
  prediction: string | number,
  category: string | null,
  cohort = "chat"
) => ({
  ...ident,
  id,
  at,
  prediction,
  cohort,
  categories: { queue: category },
  failureTraceId: "a".repeat(32),
});
const a = (id: string, at: number, actual: string | number) => ({
  ...ident,
  id,
  at,
  actual,
});
const spec = {
  schema: "amc.prediction-study/v1",
  ...ident,
  task: "classification",
  baseline: [0, 10],
  current: [10, 20],
  asOf: 20,
  minCohort: 2,
  features: ["queue"],
};
describe("delayed model outcomes", () => {
  it("pins exact model and window, computes data drift independently, and leaves sparse or pending performance unavailable", () => {
    const predictions = [
      p("b1", 0, "refund", "old"),
      p("b2", 9, "refund", "old"),
      p("a1", 10, "refund", "new"),
      p("a2", 19, "other", "new"),
      p("rare", 15, "refund", null, "rare"),
    ];
    const actuals = [
      a("a2", 25, "refund"),
      a("b2", 12, "other"),
      a("a1", 19, "refund"),
      a("b1", 8, "refund"),
    ];
    const data = {
      ...spec,
      predictions: [
        ...predictions,
        predictions[0],
        { ...predictions[1], project: "unrelated", cohort: "private" },
      ],
      actuals: [...actuals, actuals[2]],
    };
    const before = predictionCohortReport(data, "support");
    expect(before).toMatchObject({
      baseline: { predictions: 2, labeled: 2, score: 0.5 },
      current: { predictions: 3, labeled: 1, score: null },
      duplicatePredictions: 1,
      duplicateActuals: 1,
      suppressedCohorts: 1,
      drift: [{ totalVariation: 1, currentMissing: 1 }],
    });
    expect(JSON.stringify(before)).not.toContain("unrelated");
    expect(before.cohorts.map((g) => g.cohort)).toEqual(["chat"]);
    const after = predictionCohortReport({ ...data, asOf: 25 }, "support");
    expect(after.current.score).toBe(0.5);
    expect(after.current.linkedFailedTraces).toBe(1);
    expect(
      predictionCohortReport(
        {
          ...data,
          predictions: [...data.predictions].reverse(),
          actuals: [...data.actuals].reverse(),
        },
        "support"
      )
    ).toEqual(before);
    expect(() =>
      predictionCohortReport(
        { ...data, actuals: [...actuals, a("a1", 18, "other")] },
        "support"
      )
    ).toThrow(/conflicting/i);
  });
  it("measures empirical numeric drift with tied values, delayed labels and missing features", () => {
    const study = {
      ...spec,
      task: "regression",
      numericFeatures: ["confidence"],
      predictions: [
        { ...p("a1", 1, 0, "x"), numbers: { confidence: 0 } },
        { ...p("a2", 2, 0, "x"), numbers: { confidence: 0 } },
        { ...p("b1", 10, 0, "x"), numbers: { confidence: 3 } },
        p("b2", 11, 4, "x"),
      ],
      actuals: [],
    };
    const report = predictionCohortReport(study, "support");
    expect(report.predictionDrift).toMatchObject({
      distance: 0.5,
      baselineKnown: 2,
      currentKnown: 2,
    });
    expect(report.numericDrift).toMatchObject([
      { distance: null, currentMissing: 1 },
    ]);
    expect(report.current.score).toBeNull();
    expect(
      predictionCohortReport(
        {
          ...study,
          predictions: study.predictions.map((p) => ({ ...p, prediction: 0 })),
        },
        "support"
      ).predictionDrift
    ).toMatchObject({ distance: 0 });
  });
  it("binds numeric drift selections and presentation order into the snapshot identity", () => {
    const study = { ...spec, predictions: [], actuals: [] };
    const snapshot = (numericFeatures: string[]) => predictionCohortReport({ ...study, numericFeatures }, "support").snapshotDigest;
    expect(snapshot(["cost"])).not.toBe(snapshot(["latency"]));
    expect(snapshot(["cost", "latency"])).not.toBe(snapshot(["latency", "cost"]));
    expect(snapshot([])).not.toBe(predictionCohortReport(study, "support").snapshotDigest);
    expect(snapshot(["cost"])).toBe(snapshot(["cost"]));
  });
  it("counts a missing own feature when its name is inherited from the object prototype", () => {
    const rows = [1, 2, 11, 12].map(at => ({ ...p(String(at), at, "ok", null), numbers: {} }));
    const result = predictionCohortReport({ ...spec, features: ["constructor"], numericFeatures: ["toString"], predictions: rows, actuals: [] }, "support");
    expect(result.drift[0]).toMatchObject({ baselineKnown: 0, currentKnown: 0, totalVariation: null });
    expect(result.numericDrift?.[0]).toMatchObject({ baselineKnown: 0, currentKnown: 0, distance: null });
  });
  it("reports regression MAE and rejects mixed task types and overlapping windows", () => {
    const rows = [p("a", 10, 0, "in"), p("b", 11, 4, "in")],
      actuals = [a("b", 12, 6), a("a", 11, 0)];
    expect(
      predictionCohortReport(
        { ...spec, task: "regression", predictions: rows, actuals },
        "support"
      )
    ).toMatchObject({ metric: "mean-absolute-error", current: { score: 1 } });
    expect(() =>
      predictionCohortReport({ ...spec, predictions: rows, actuals }, "support")
    ).toThrow(/type/i);
    expect(() =>
      predictionCohortReport(
        { ...spec, current: [9, 20], predictions: [], actuals: [] },
        "support"
      )
    ).toThrow(/windows/i);
  });
});
