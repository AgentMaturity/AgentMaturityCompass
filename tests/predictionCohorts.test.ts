import { describe, it, expect } from "vitest";
import { predictionCohortReport } from "../src/monitoring/predictionCohorts.js";
const ident = { project: "support", model: "routing", version: "r1" };
const p = (id: string, at: number, prediction: string | number, category: string | null, cohort = "chat") => ({
  ...ident,
  id,
  at,
  prediction,
  cohort,
  categories: { queue: category },
  failureTraceId: "a".repeat(32),
});
const a = (id: string, at: number, actual: string | number) => ({ ...ident, id, at, actual });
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
    const actuals = [a("a2", 25, "refund"), a("b2", 12, "other"), a("a1", 19, "refund"), a("b1", 8, "refund")];
    const data = {
      ...spec,
      predictions: [...predictions, predictions[0], { ...predictions[1], project: "unrelated", cohort: "private" }],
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
        { ...data, predictions: data.predictions.toReversed(), actuals: data.actuals.toReversed() },
        "support"
      )
    ).toEqual(before);
    expect(() => predictionCohortReport({ ...data, actuals: [...actuals, a("a1", 18, "other")] }, "support")).toThrow(
      /conflicting/i
    );
  });
  it("reports regression MAE and rejects mixed task types and overlapping windows", () => {
    const rows = [p("a", 10, 0, "in"), p("b", 11, 4, "in")],
      actuals = [a("b", 12, 6), a("a", 11, 0)];
    expect(
      predictionCohortReport({ ...spec, task: "regression", predictions: rows, actuals }, "support")
    ).toMatchObject({ metric: "mean-absolute-error", current: { score: 1 } });
    expect(() => predictionCohortReport({ ...spec, predictions: rows, actuals }, "support")).toThrow(/type/i);
    expect(() =>
      predictionCohortReport({ ...spec, current: [9, 20], predictions: [], actuals: [] }, "support")
    ).toThrow(/windows/i);
  });
});
