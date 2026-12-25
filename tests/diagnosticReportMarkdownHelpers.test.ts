import { describe, expect, it } from "vitest";
import { markdownCell, markdownHeatmap, markdownMetricValidation } from "../src/diagnostic/reportMarkdown.js";
import type { MetricValidationReport } from "../src/types.js";

type Row = MetricValidationReport["rows"][number];

const thresholdPolicy = { minSampleSize: 5, minConstructValidity: 0.6, minCounterfactualResponsiveness: 0.5,
  minValidationFacetCoverage: 0.7, minConfounderControlCoverage: 0.4, maxConfidenceIntervalWidth: 12 };

const fullRow = { metricId: "m.full", owner: "ops", sampleSize: 9, constructValidity: 0.912, counterfactualResponsiveness: 0.5,
  counterfactualSampleSize: 4, validationFacetCoverage: 0.75, validationFacetSampleSize: 3, confounderControlCoverage: 0.25,
  confounderControlSampleSize: 2, interRaterAgreement: 0.8, testRetestStability: 0.66, confidenceInterval: { lower: 1.04, upper: 2.96 },
  status: "PASS", warnings: ["w1", "w2"] } as unknown as Row;
const emptyRow = { metricId: "m.empty", owner: "qa", sampleSize: 0, constructValidity: null, counterfactualResponsiveness: null,
  counterfactualSampleSize: 0, validationFacetCoverage: null, validationFacetSampleSize: 0, confounderControlCoverage: null,
  confounderControlSampleSize: 0, interRaterAgreement: null, testRetestStability: null, confidenceInterval: null,
  status: "INSUFFICIENT", warnings: [] } as unknown as Row;

const report = (extra: Partial<MetricValidationReport>) =>
  ({ failClosed: true, thresholdPolicy, rows: [fullRow, emptyRow], ...extra }) as unknown as MetricValidationReport;

describe("diagnostic report markdown helpers", () => {
  it("renders the heatmap header and one row per question", () => {
    expect(markdownHeatmap([{ questionId: "AMC-1.1", current: 1, target: 3, gap: 2 }]))
      .toBe("| Question | Current | Target | Gap |\n|---|---:|---:|---:|\n| AMC-1.1 | 1 | 3 | 2 |");
  });

  it("escapes pipes and collapses whitespace in a cell", () => {
    expect(markdownCell("  a|b \n\t c  ")).toBe("a\\|b c");
  });

  it("says the table is unavailable when there is no metric validation", () => {
    expect(markdownMetricValidation(undefined)).toBe("- Metric validation table unavailable in this report.");
  });

  it("renders every value and the not-evaluated forms of each column", () => {
    const text = markdownMetricValidation(report({ evalPack: { manifestHash: "abc", replayable: true } as never,
      ciGate: { passed: true, summary: "all good" } as never }));
    expect(text).toContain("- Fail Closed: YES");
    expect(text).toContain("minSampleSize=5, minConstructValidity=0.6, minCounterfactualResponsiveness=0.5, minValidationFacetCoverage=0.7, minConfounderControlCoverage=0.4, maxCIWidth=12");
    expect(text).toContain("- Eval Pack Hash: abc");
    expect(text).toContain("- Eval Pack Replayable: YES");
    expect(text).toContain("- CI Gate: PASS (all good)");
    expect(text).toContain("| m.full | ops | 9 | 0.91 | 0.50 (4) | 0.75 (3) | 0.25 (2) | 0.80 | 0.66 | 1.0-3.0 | PASS | w1; w2 |");
    expect(text).toContain("| m.empty | qa | 0 | not evaluated | - | - | - | - | - | not evaluated | INSUFFICIENT | - |");
  });

  it("shows a failing gate, a non-replayable pack, and absent pack and gate", () => {
    const failing = markdownMetricValidation(report({ failClosed: false, evalPack: { manifestHash: "h", replayable: false } as never,
      ciGate: { passed: false, summary: "2 below" } as never }));
    expect(failing).toContain("- Fail Closed: NO");
    expect(failing).toContain("- Eval Pack Replayable: NO");
    expect(failing).toContain("- CI Gate: FAIL (2 below)");
    const absent = markdownMetricValidation(report({}));
    expect(absent).toContain("- Eval Pack Hash: unavailable");
    expect(absent).toContain("- Eval Pack Replayable: NO");
    expect(absent).toContain("- CI Gate: unavailable\n");
  });
});

it("preserves a literal backslash before an escaped cell separator", () => {
  expect(markdownCell("a\\|b\r\nc")).toBe("a\\\\\\|b c");
});
