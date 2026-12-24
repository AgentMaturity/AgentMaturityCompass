import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { buildAgentConfig } from "../../src/fleet/registry.js";
import { generateTransparencyReport, renderTransparencyReportMarkdown } from "../../src/transparency/transparencyReport.js";
import { diagnosticReport } from "../helpers/reasoningMemoryFixture.js";

test("a BOM without a diagnostic run supplies its evidence and counts only packs scoring at least 70", () => {
  const workspace = mkdtempSync(join(tmpdir(), "amc-bom-report-"));
  const agentId = "fixture", folder = join(workspace, ".amc", "agents", agentId);
  try {
    const config = buildAgentConfig({ agentId, agentName: "Desk", role: "Review", domain: "Fiction",
      primaryTasks: ["Review drafts"], stakeholders: ["Owner"], riskTier: "low", templateId: "openai",
      baseUrl: "https://fixture.invalid", routePrefix: "/fixture", auth: { type: "none" } });
    mkdirSync(join(folder, "bom"), { recursive: true });
    writeFileSync(join(folder, "agent.config.yaml"), JSON.stringify(config));
    const report = () => generateTransparencyReport(agentId, workspace);
    expect(report().identity.lastAssessed).toBe("never");
    const bom = join(folder, "bom", "desk.json");
    const data = { runId: "fixture-run", generatedTs: 1000, assurancePackScores: { first: 69, second: 70, third: 90 },
      layerScores: [{ layerName: "Review", avgFinalLevel: 2, confidenceWeightedFinalLevel: 1.5 }] };
    writeFileSync(bom, JSON.stringify({ ...data, activeFreezeActionClasses: [] }));
    const result = report();
    expect(result.identity).toMatchObject({ maturityLevel: 2, lastAssessed: new Date(1000).toISOString() });
    expect(result.dimensions).toMatchObject([{ name: "Review", level: 2, confidenceWeighted: 1.5 }]);
    expect(result.trustEvidence).toMatchObject({ latestRunId: "fixture-run", assurancePacksCovered: 3, assurancePacksPassed: 2 });
    expect(renderTransparencyReportMarkdown(result)).toContain("| Assurance Packs Passed | 2 |");

    // A newer run is what counts, and its broken boundary and contradictions stand among the risks.
    mkdirSync(join(folder, "runs"));
    const run = { ...diagnosticReport("newest-run"), agentId, contradictionCount: 2, unsupportedClaimCount: 6, trustBoundaryViolated: true };
    const measured = (more: object = {}) => {
      writeFileSync(join(folder, "runs", "newest-run.json"), JSON.stringify({ ...run, ...more }));
      return report();
    };
    expect(measured()).toMatchObject({ trustEvidence: { latestRunId: "newest-run", assurancePacksCovered: 3 }, risks: expect.arrayContaining([
      { severity: "critical", description: expect.stringMatching(/^6 unsupported claims/), dimension: "Evidence & Auditability" },
      { severity: "high", description: "2 contradictions in evidence chain", dimension: "Evidence & Auditability" },
      { severity: "critical", description: "Trust boundary violation detected", dimension: "Security & Isolation" }]) });
    expect(measured({ trustBoundaryMessage: "The agent wrote its own evidence" }).risks.map(risk => risk.description)).toContain("The agent wrote its own evidence");
    rmSync(join(folder, "runs"), { recursive: true });
    writeFileSync(bom, "{");
    expect(report().trustEvidence).toMatchObject({ latestRunId: "unknown", assurancePacksCovered: 0 });
  } finally { rmSync(workspace, { recursive: true, force: true }); }
});
