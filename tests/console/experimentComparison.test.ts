import { describe, expect, it } from "vitest";
import { experimentComparisonHtml, experimentGateHtml, experimentSummaryCells } from "../../src/console/assets/experimentComparison.js";

const report = {
  schemaVersion: 2, runId: "example-run", baselineConfigId: "before", candidateConfigId: "after",
  counts: { cases: 3, pairedCases: 2, excludedCases: 1 }, upliftSuccessRate: 0.25, upliftValuePoints: 0,
  baselineCostPerSuccess: 100, candidateCostPerSuccess: 0, confidenceInterval95: [-3, 8],
  cases: [
    { caseId: "ok", title: "Answer <one>", baselineStatus: "passed", candidateStatus: "passed", paired: true,
      baselineValuePoints: 0, candidateValuePoints: 75, baselineCost: null, candidateCost: 0 },
    { caseId: "timed-out", baselineStatus: "passed", candidateStatus: "unavailable", paired: true,
      baselineValuePoints: 20, candidateValuePoints: 0, baselineCost: 12, candidateCost: null },
    { caseId: "no-baseline", baselineStatus: "unavailable", candidateStatus: "failed", paired: false,
      baselineValuePoints: null, candidateValuePoints: 0, baselineCost: null, candidateCost: null },
  ],
  warnings: ["One case lacked baseline evidence."],
};

describe("Studio experiment comparisons", () => {
  it("displays rates in percentage points and observed zeros with their denominators", () => {
    const summary = experimentSummaryCells({ latestRun: report });
    for (const label of ["Report available", "2 of 3 paired · 1 excluded", "<td>25</td>", "<td>0</td>", "<td>0×</td>"]) expect(summary).toContain(label);
    expect(summary).not.toMatch(/READY|promote|gate passed/i);
  });

  it("keeps no run, a refused report and a missing or undefined cost distinct", () => {
    expect(experimentSummaryCells({ latestRun: null })).toContain("No run");
    const refused = experimentSummaryCells({ latestRun: report, latestRunProblem: "<unsealed>" });
    expect(refused).toContain("Report refused: &lt;unsealed&gt;");
    expect(refused).not.toContain("<td>25</td>");
    expect(experimentSummaryCells({ latestRun: { ...report, baselineCostPerSuccess: null } })).toMatch(/<td>Unavailable<\/td>$/);
    expect(experimentSummaryCells({ latestRun: { ...report, baselineCostPerSuccess: 0 } })).toContain("Undefined (both zero)");
    expect(experimentSummaryCells({ latestRun: { ...report, baselineCostPerSuccess: 0, candidateCostPerSuccess: 5 } })).toContain("Unbounded (zero baseline)");
  });

  it("shows case outcomes, including a missing candidate scored zero; excludes missing baselines", () => {
    const html = experimentComparisonHtml(report);
    expect(html).toContain("Paired 95% interval for the value difference (points): [-3, 8]");
    expect(html).toContain("Baseline: 100 · Candidate: 0");
    expect(html).toContain("Answer &lt;one&gt;");
    expect(html).toMatch(/timed-out<\/th>\s*<td>Paired<\/td><td>passed<\/td><td>unavailable<\/td>\s*<td>20<\/td><td>0<\/td>/);
    expect(html).toMatch(/no-baseline<\/th>\s*<td>Excluded<\/td><td>unavailable<\/td><td>failed<\/td>/);
    expect(html).toContain("One case lacked baseline evidence.");
  });

  it("keeps every recorded attempt visible and preserves missing spend and measured zero", () => {
    const html = experimentComparisonHtml({...report, execution: {evaluatedSplit: "validation", executions: [
      {caseId: "id-1", side: "candidate", trialId: "one", outcome: "completed", durationMs: 12, resources: {observedTokens: 0, reportedCostUsd: 0, receiptState: "recorded"}},
      {caseId: "id-1", side: "candidate", trialId: "two", outcome: "unavailable", reason: "<timeout>", durationMs: 98},
      {caseId: "id-1", side: "candidate", trialId: "three", outcome: "unavailable", durationMs: 102}
    ]}});
    expect(html).toContain("3 recorded"); expect(html).toContain("&lt;timeout&gt;");
    expect(html).toContain("Complete reported USD"); expect(html).toContain("Estimated USD subtotal");
    for (const held of ["one","two","three"]) expect(html).toContain("<td>" + held + "</td>");
    expect(html).toMatch(/<td>12<\/td><td>0<\/td>\s*<td>0<\/td><td>Unavailable/);
  });

  it("counts every recorded duration by arm, links the correct rows and keeps unknown latency separate from zero", () => {
    const attempt = (caseId: string, side: string, trialId: string, durationMs: number | null) =>
      ({caseId, side, trialId, durationMs, outcome: durationMs === 102 ? "unavailable" : "completed"});
    const html = experimentComparisonHtml({ ...report, methodVersion: "casebook-paired/2",
      execution: {caseIds: ["ok", "timed-out"], executions: [
        attempt("ok", "candidate", "c1", 1), attempt("ok", "baseline", "b", 0),
        attempt("ok", "candidate", "c2", 98), attempt("ok", "candidate", "c3", 102),
        {...attempt("timed-out", "baseline", "b", null), resources: {sessions: [{sessionId: "sid<1>"}]}},
        attempt("timed-out", "baseline", "b", -1),
      ]} });
    expect(html).toMatch(/baseline<\/th><td>1 of 3<\/td><td>2<\/td>\s*<td>0<\/td><td>0<\/td>/);
    expect(html).toMatch(/candidate<\/th><td>3 of 3<\/td><td>0<\/td>\s*<td>98<\/td><td>102<\/td>/);
    expect(html).toContain("candidate · 3 distinct trial IDs");
    expect(html).toContain("2 selected cases");
    expect(html).toContain("Calculated by paired bootstrap over matched cases.");
    expect(html).toContain("project trace links or planned repetition count");
    expect(html).toContain("sid&lt;1&gt;");
    expect(html).toContain("candidate · No execution recorded");
    for (const index of [0, 1, 2, 3, 4, 5]) {
      expect(html).toContain(`href="#experiment-attempt-${index}"`);
      expect(html).toContain(`id="experiment-attempt-${index}"`);
    }
    expect(html).toContain("<td>75</td><td>");
  });

  it("explains insufficient uncertainty, an unrecorded arm, and excluded outcome reasons", () => {
    const html = experimentComparisonHtml({ ...report, confidenceStatus: "insufficient",
      cases: [{ ...report.cases[2], reasons: ["No <matching> evidence."] }],
      execution: {executions: [{ side: "candidate", caseId: "no-baseline", durationMs: null }]} });
    expect(html).toContain("Unavailable (insufficient paired cases)");
    expect(html).toContain("No &lt;matching&gt; evidence.");
    expect(html).toContain("Trial count unavailable");
    const empty = { ...report, counts: { ...report.counts, baselineSuccesses: 1, candidateSuccesses: 0 } };
    expect(experimentComparisonHtml(empty)).toContain("Baseline: 100 · Candidate: Unavailable");
    expect(experimentComparisonHtml(empty)).toContain("Successful paired cases · Baseline 1 · Candidate 0");
    expect(experimentComparisonHtml(empty)).toContain("Execution history unavailable");
    expect(experimentSummaryCells({latestRun: empty})).toMatch(/<td>Unavailable<\/td>$/);
    expect(html).toMatch(/baseline<\/th><td>0 of 0<\/td><td>0<\/td>\s*<td>Unavailable<\/td><td>Unavailable<\/td>/);
    expect(html).toMatch(/candidate<\/th><td>0 of 1<\/td><td>1<\/td>\s*<td>Unavailable<\/td><td>Unavailable<\/td>/);
  });

  it("labels legacy data and suppresses uplift with no paired cases", () => {
    const legacy = { cases: [{ caseId: "early", baselineSuccess: true, candidateSuccess: false }], confidenceInterval95: null };
    expect(experimentSummaryCells({ latestRun: legacy })).toContain("Legacy report");
    const html = experimentComparisonHtml(legacy);
    for (const label of ["Legacy case coverage: Unavailable", "Unrecorded", "passed (legacy)", "failed (legacy)"]) expect(html).toContain(label);
    const zero = { ...report, counts: { cases: 3, pairedCases: 0, excludedCases: 3 }, cases: [] };
    expect(experimentSummaryCells({ latestRun: zero })).not.toContain("<td>25</td>");
    expect(experimentComparisonHtml(zero)).toContain("No case rows were recorded");
    expect(experimentComparisonHtml(null)).toContain("Comparison unavailable");
  });

  it("shows the explicit decision, source run and reason returned by the gate", () => {
    const html = experimentGateHtml({ status: "inconclusive", decision: "abstain", reasons: ["Counts < 5"], report }, "gates/experiment.json");
    for (const label of ["Policy gate · inconclusive", "example-run · abstain", "gates/experiment.json", "Counts &lt; 5"]) expect(html).toContain(label);
  });
});
