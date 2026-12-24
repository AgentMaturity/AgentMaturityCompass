/// <reference types="node" />
import { expect, test } from "vitest";
import { buildQuestionExplainabilityReport, type QuestionExplainabilityInputRow } from "../../src/diagnostic/questionScoreExplainability.js";
import { getQuestionSet } from "../../src/diagnostic/questionSets.js";
import { computeDiagnosticMetaConfidence, computeQuestionMetaConfidence } from "../../src/diagnostic/metaConfidence.js";
import { baselineRunReport, observedRunReport } from "../helpers/actionPolicyFixtures.js";

const question = getQuestionSet().questions.find(q => q.id === "AMC-1.1")!;
const score = { questionId: question.id, claimedLevel: 1, supportedMaxLevel: 0, finalLevel: 0,
  confidence: 0, evidenceEventIds: [], flags: [], narrative: "No measurements." };

function explain(input: Partial<QuestionExplainabilityInputRow>) {
  return buildQuestionExplainabilityReport({
    agentId: "default", runId: "gaps", generatedAt: "2026-12-01T00:00:00.000Z",
    rows: [{ question, score, acceptedEvidence: [], rejectedEvidence: [], missingGateReasons: [], ...input }]
  });
}

test("empty and partial drilldowns preserve missing evidence and count distinct artifact links", () => {
  const empty = { drilldownId: " ", sourceRef: "", status: "missing" } as const;
  const linked = { ...empty, drilldownId: "details", sourceRef: "test-project", sourceKind: "repository" as const,
    evidencePreviewState: "error" as const, uiRoutePath: " /details ", sourceArtifactLinks: ["a", "a", "b", ""],
    evidenceRefs: ["one"], rejectedEvidenceRefs: ["two"], repairHint: " Retry preview " };
  const result = explain({ obsStudioDrilldownLens: [empty, linked, { ...linked, sourceArtifactLinkCount: 5 }] });
  expect(result.failClosed).toBe(true);
  const [missing, partial, counted] = result.rows[0]!.obsStudioDrilldownLens!;
  expect(missing).toMatchObject({ drilldownId: "unknown-obs-studio-drilldown", sourceRef: "unknown-source",
    sourceKind: "custom", evidencePreviewState: "custom", uiRoutePath: "unknown-studio-route", sourceArtifactLinkCount: null });
  expect(partial).toMatchObject({ sourceKind: "repository", evidencePreviewState: "error", uiRoutePath: "/details",
    sourceArtifactLinks: ["a", "b"], sourceArtifactLinkCount: 2, evidenceRefs: ["one"], rejectedEvidenceRefs: ["two"],
    repairHint: "Retry preview" });
  expect(counted?.sourceArtifactLinkCount).toBe(5);
  expect(counted?.rowHash).not.toBe(partial?.rowHash);
});

test("missing evaluation inputs remain unknown instead of reporting a measured zero or improvement", () => {
  const missing = { status: "missing", sourceRef: "" } as const;
  const report = explain({
    landscapeLens: [{ ...missing, landscapeId: " " }],
    testSuiteEvaluationLens: [{ ...missing, suiteId: "", datasetRef: "", testCaseId: "" }],
    codeQuestQualityLens: [{ ...missing, frameworkId: "", taskId: "", dimensionRegressionCount: -1,
      dimensions: [{ dimensionId: "", candidateScore0to1: 1 }, { dimensionId: "speed" }] }]
  });
  const row = report.rows[0]!;
  expect(row.status).toBe("needs_evidence");
  expect(row.landscapeLens[0]).toMatchObject({ landscapeId: "unknown-landscape", updateCadence: "unknown",
    category: "custom", freshnessDays: null, datasetRefs: [], datasetHashes: [] });
  expect(row.testSuiteEvaluationLens[0]).toMatchObject({ suiteId: "unknown-test-suite", datasetRef: "unknown-dataset",
    testCaseId: "unknown-test-case", passRate0to1: null, evaluatorIds: [], adapter: "custom" });
  expect(row.codeQuestQualityLens[0]).toMatchObject({ frameworkId: "unknown-codequest-framework",
    taskId: "unknown-code-quality-task", dimensionRegressionCount: null, dimensions: [
      { dimensionLabel: "Unknown code-quality dimension", scoreDelta0to1: null, baselineScore0to1: null },
      { dimensionLabel: "speed", minScoreDelta0to1: null }
    ] });
});

test("incomplete rubric entries have no weight and retain repair guidance", () => {
  const row = explain({
    componentDiagnostics: [{ componentId: "", componentType: "retrieval", status: "missing" }],
    criteriaDiagnostics: [{ criterionId: "", criterionType: "policy_gate", status: "missing" }],
    ragFlowDiagnostics: [{ flowId: "", status: "missing" }],
    rubricLens: [{ rubricId: "", rubricVersion: "", checks: [{ checkId: "", pillar: "", status: "fail" }] }]
  }).rows[0]!;
  expect(row.componentDiagnostics[0]).toMatchObject({ componentId: "unknown-component", repairHint: expect.stringContaining("signed proof") });
  expect(row.criteriaDiagnostics[0]).toMatchObject({ criterionId: "unknown-criterion", judgeRef: null });
  expect(row.ragFlowDiagnostics[0]).toMatchObject({ flowId: "unknown-rag-flow", vectorSearchBackend: "custom", metricIds: [] });
  expect(row.rubricLens[0]).toMatchObject({ grade: "ungraded", rubricId: "unknown-rubric", rubricVersion: "unknown-version",
    checks: [{ pillar: "general", weight: 0, fixHint: expect.stringContaining("evidence") }] });
});

test.each([
  ["", "", "Target L1: collect signed, question-tagged evidence and rerun the diagnostic."],
  ["Add a receipt", "", "Add a receipt Target L1: collect signed evidence that satisfies the next maturity gate."],
  ["", "Check receipts. More details.", "Target L1: Check receipts."]
])("repair guidance uses available hints (%s, %s)", (upgradeHints, evidenceGateHints, expected) => {
  const row = explain({ question: { ...question, upgradeHints, evidenceGateHints } }).rows[0]!;
  expect(row.repairHint).toBe(expected);
});

test("confidence separates absent history, unmeasured evidence and zero trust shares", () => {
  const current = observedRunReport("default");
  const prior = { ...current, questionScores: [] };
  expect(computeDiagnosticMetaConfidence(prior)).toMatchObject({ overallConfidence: 0, heatmapData: [] });
  const baseline = baselineRunReport("default");
  expect(computeQuestionMetaConfidence(score, baseline, { priorRuns: [prior] }).factors)
    .toMatchObject({ evidenceVolume: 0, evidenceDiversity: 0, consistency: 0.5, trustTierQuality: 0 });
  expect(computeQuestionMetaConfidence(score, { ...baseline, evidenceCoverage: 1 }).factors.trustTierQuality).toBe(0);
  const legacy = { ...current };
  Reflect.deleteProperty(legacy, "evidenceTrustCoverage");
  expect(computeQuestionMetaConfidence(score, legacy).factors.trustTierQuality).toBe(0.5);
});
