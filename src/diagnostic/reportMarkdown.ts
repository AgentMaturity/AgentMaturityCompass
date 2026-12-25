import { markdownTableText } from "../utils/markdownTableText.js";
import type { MetricValidationReport } from "../types.js";

/** Markdown helpers for the diagnostic report (moved out of runner.ts to keep it within its line budget). */
export function markdownHeatmap(diff: Array<{ questionId: string; current: number; target: number; gap: number }>): string {
  const header = "| Question | Current | Target | Gap |\n|---|---:|---:|---:|";
  const rows = diff
    .map((row) => `| ${row.questionId} | ${row.current} | ${row.target} | ${row.gap} |`)
    .join("\n");
  return `${header}\n${rows}`;
}

export function markdownCell(input: string): string {
  return markdownTableText(input).replace(/\s+/g, " ").trim();
}

export function markdownMetricValidation(metricValidation: MetricValidationReport | undefined): string {
  const metricEvalPack = metricValidation?.evalPack;
  const metricCiGate = metricValidation?.ciGate;
  return metricValidation
    ? [
        `- Fail Closed: ${metricValidation.failClosed ? "YES" : "NO"}`,
        `- Thresholds: minSampleSize=${metricValidation.thresholdPolicy.minSampleSize}, minConstructValidity=${metricValidation.thresholdPolicy.minConstructValidity}, minCounterfactualResponsiveness=${metricValidation.thresholdPolicy.minCounterfactualResponsiveness}, minValidationFacetCoverage=${metricValidation.thresholdPolicy.minValidationFacetCoverage}, minConfounderControlCoverage=${metricValidation.thresholdPolicy.minConfounderControlCoverage}, maxCIWidth=${metricValidation.thresholdPolicy.maxConfidenceIntervalWidth}`,
        `- Eval Pack Hash: ${metricEvalPack?.manifestHash ?? "unavailable"}`,
        `- Eval Pack Replayable: ${metricEvalPack?.replayable ? "YES" : "NO"}`,
        `- CI Gate: ${metricCiGate ? (metricCiGate.passed ? "PASS" : "FAIL") : "unavailable"}${metricCiGate ? ` (${metricCiGate.summary})` : ""}`,
        "",
        "| Metric | Owner | Sample | Construct Validity | Counterfactual | Facet Coverage | Confounder Control | Inter-Rater | Test-Retest | 95% CI | Status | Warnings |",
        "|---|---|---:|---:|---:|---:|---:|---:|---:|---|---|---|",
        ...metricValidation.rows.map((row) => {
          const interval = row.confidenceInterval;
          return `| ${row.metricId} | ${row.owner} | ${row.sampleSize} | ${row.constructValidity === null ? "not evaluated" : row.constructValidity.toFixed(2)} | ${row.counterfactualResponsiveness === null ? "-" : `${row.counterfactualResponsiveness.toFixed(2)} (${row.counterfactualSampleSize})`} | ${row.validationFacetCoverage === null ? "-" : `${row.validationFacetCoverage.toFixed(2)} (${row.validationFacetSampleSize})`} | ${row.confounderControlCoverage === null ? "-" : `${row.confounderControlCoverage.toFixed(2)} (${row.confounderControlSampleSize})`} | ${row.interRaterAgreement === null ? "-" : row.interRaterAgreement.toFixed(2)} | ${row.testRetestStability === null ? "-" : row.testRetestStability.toFixed(2)} | ${interval === null ? "not evaluated" : `${interval.lower.toFixed(1)}-${interval.upper.toFixed(1)}`} | ${row.status} | ${row.warnings.join("; ") || "-"} |`;
        })
      ].join("\n")
    : "- Metric validation table unavailable in this report.";
}
