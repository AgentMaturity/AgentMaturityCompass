import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, test, vi } from "vitest";
import { evaluateGatePolicy } from "../../src/ci/gate.js";
import { checkThresholds } from "../../src/config/amcConfigLoader.js";
import { integrityText, measuredEvidence } from "../../src/diagnostic/evidenceReadiness.js";
import { generateReport, runDiagnostic } from "../../src/diagnostic/runner.js";
import { getAgentPaths } from "../../src/fleet/paths.js";
import { calculateForecast } from "../../src/forecast/forecastEngine.js";
import { computeOrgScorecard } from "../../src/org/orgEngine.js";
import { renderOrgNodeReportMarkdown } from "../../src/org/orgReports.js";
import { assignAgentToNode, initOrgConfig } from "../../src/org/orgStore.js";
import { collectPassportData } from "../../src/passport/passportCollector.js";
import { defaultPassportPolicy } from "../../src/passport/passportPolicySchema.js";
import { generateTransparencyReport, renderTransparencyReportMarkdown } from "../../src/transparency/transparencyReport.js";
import type { DiagnosticReport, GatePolicy } from "../../src/types.js";
import { initWorkspace } from "../../src/workspace.js";
import { writeAnchoredRun } from "../helpers/sealedRun.js";
import { pinWorkspaceMonitor } from "../helpers/trustContext.js";

/**
 * S-20: a run that accepted no evidence records integrity 0 and, for the rows AMC wrote itself, an observed share of 1.
 * Neither is a result, so nothing a person reads and no export or average may show them as one. The recorded numbers
 * stay, because older readers and the governor's trust tier rest on them.
 */
let workspace: string;
let empty: DiagnosticReport;
const wholeReport = (over: Partial<DiagnosticReport>): DiagnosticReport => {
  const { notMeasured: _notMeasured, ...run } = empty;
  return { ...run, ...over };
};

beforeAll(async () => {
  vi.stubEnv("AMC_VAULT_PASSPHRASE", "synthetic-empty-run-fixture");
  workspace = realpathSync(mkdtempSync(join(tmpdir(), "amc-empty-run-")));
  initWorkspace({ workspacePath: workspace, trustBoundaryMode: "isolated" });
  pinWorkspaceMonitor(workspace); // the organization takes in valid runs only, and a run under no pinned key is not one
  empty = await runDiagnostic({ workspace, agentId: "default", window: "14d", targetName: "default", claimMode: "auto" });
}, 120_000);
afterAll(() => {
  vi.unstubAllEnvs();
  rmSync(workspace, { recursive: true, force: true });
});

test("an empty run records that it measured neither value, keeps the recorded numbers, and its report says so", () => {
  expect(empty).toMatchObject({ evidenceCoverage: 0, integrityIndex: 0, evidenceTrustCoverage: { observed: 1 },
    notMeasured: ["integrityIndex", "evidenceTrustCoverage"] });
  const markdown = generateReport(empty, "md") as string;
  expect(markdown).toContain("- IntegrityIndex: not measured (");
  expect(markdown).toContain("- Evidence Trust Coverage: not measured\n");
});

test("a report written before the field reads the same, and a run with evidence keeps its numbers", () => {
  const old = wholeReport({});
  expect(old).not.toHaveProperty("notMeasured");
  expect(measuredEvidence(old)).toEqual({ integrityIndex: null, shares: null });
  expect(generateReport(old, "md")).toContain("- IntegrityIndex: not measured (");
  const measured = wholeReport({ evidenceCoverage: 0.4, integrityIndex: 0, evidenceTrustCoverage: { observed: 0.75, attested: 0.25, selfReported: 0 } });
  expect(integrityText(measured)).toBe("0.000"); // a measured 0 stays a 0
  expect(generateReport(measured, "md")).toContain("- Evidence Trust Coverage: OBSERVED 75.0% | ATTESTED 25.0% | SELF_REPORTED 0.0%");
});

test("a gate still fails on an empty run and says that nothing measured the value", () => {
  const policy = { minIntegrityIndex: 0.5, minOverall: 0, minLayer: {}, requireObservedForLevel5: false, denyIfLowTrust: false } as unknown as GatePolicy;
  const gate = evaluateGatePolicy({ report: empty, policy });
  expect(gate.pass).toBe(false);
  expect(gate.reasons).toContain("IntegrityIndex was not measured (no accepted evidence); the minimum is 0.500");
  const thresholds = checkThresholds({ thresholds: { minIntegrityIndex: 0.5 } } as Parameters<typeof checkThresholds>[0],
    { integrityIndex: measuredEvidence(empty).integrityIndex, layerScores: [], trustLabel: empty.trustLabel });
  expect(thresholds).toEqual({ passed: false, failures: ["IntegrityIndex not measured (no accepted evidence); the threshold is 0.5"] });
});

test("the forecast, the organization, the passport and the transparency report count no share and no integrity for it", () => {
  const scope = { type: "AGENT" as const, id: "default" };
  const cold = calculateForecast({ workspace, scope });
  expect(cold.forecast.evidenceCoverage).toMatchObject({ observedShare: 0, attestedShare: 0, selfReportedShare: 0 });
  expect(cold.forecast.reasons).toContain("INTEGRITY_NOT_MEASURED");
  expect(cold.advisories.map(row => row.severity)).toEqual(["INFO"]);
  expect(collectPassportData({ workspace, scopeType: "AGENT", scopeId: "default", policy: defaultPassportPolicy() }).passport.trust)
    .toMatchObject({ integrityIndex: null, evidenceCoverage: null });

  initOrgConfig(workspace);
  assignAgentToNode({ workspace, agentId: "default", nodeId: "enterprise" });
  const card = computeOrgScorecard({ workspace, window: "30d" });
  expect(card.nodes.find(node => node.nodeId === "enterprise")).toMatchObject({ runRefs: [empty.runId],
    evidenceCoverage: { observedRatio: 0, attestedRatio: 0, selfReportedRatio: 0 } });
  expect(renderOrgNodeReportMarkdown(card, "enterprise")).toMatch(/- IntegrityIndex: not measured\n[\s\S]*- OBSERVED coverage: not measured\n/);

  const report = generateTransparencyReport("default", workspace);
  expect(report.trustEvidence.integrityIndex).toBeNull();
  expect(renderTransparencyReportMarkdown(report)).toContain("| Integrity Index | not measured |");
});

test("one empty run between two measured ones does not move the forecast's shares", () => {
  const now = Date.now();
  const shares = { observed: 0.6, attested: 0.1, selfReported: 0.3 };
  for (const [index, over] of [{ evidenceCoverage: 0.5, integrityIndex: 0.5, evidenceTrustCoverage: shares }, {},
    { evidenceCoverage: 0.5, integrityIndex: 0.5, evidenceTrustCoverage: shares }].entries()) {
    const ts = now + (index + 1) * 1_000;
    writeAnchoredRun(workspace, getAgentPaths(workspace, "default").runsDir, wholeReport({ ...over, runId: `run-${index}`, ts, windowEndTs: ts }));
  }
  const { forecast } = calculateForecast({ workspace, scope: { type: "AGENT", id: "default" } });
  expect(forecast.evidenceCoverage).toMatchObject({ observedShare: 0.6, attestedShare: 0.1, selfReportedShare: 0.3, observedRuns: 2 });
});
