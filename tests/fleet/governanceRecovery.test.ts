/// <reference types="node" />
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import YAML from "yaml";
import { afterEach, expect, test, vi } from "vitest";
import { applyFleetGovernancePolicy, buildFleetHealthDashboard, defineFleetSlo, generateFleetComplianceReport,
  listFleetGovernancePolicies, normalizeFleetEnvironment, parseFleetSloObjective, tagFleetAgentEnvironment } from "../../src/fleet/governance.js";
import { getAgentPaths } from "../../src/fleet/paths.js";
import { buildAgentConfig, initFleet, scaffoldAgent } from "../../src/fleet/registry.js";
import { lockVault } from "../../src/vault/vault.js";
import { observedRunReport } from "../helpers/actionPolicyFixtures.js";
import { checkpointWorkspace, freshHome } from "../helpers/checkpointWorkspace.js";

const LOADED_MS = 120_000;
const roots: string[] = [];
afterEach(() => {
  vi.unstubAllEnvs();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

test("a policy saved before promotion follows the agent into production and appears in its report", () => {
  freshHome(roots);
  const workspace = checkpointWorkspace(roots);
  try {
    initFleet(workspace, { orgName: "Test fleet" });
    scaffoldAgent(workspace, buildAgentConfig({ agentId: "draft", agentName: "Draft", role: "helper",
      domain: "general", primaryTasks: ["file"], stakeholders: ["owner"], riskTier: "med", environment: "development",
      templateId: "openai", baseUrl: "https://model.invalid", routePrefix: "/model", auth: { type: "bearer_env", env: "TEST_MODEL" } }));
    const { updatedAgentIds } = applyFleetGovernancePolicy({ workspace, policyId: "production-review",
      description: "Review required", environment: "prod", minimumDimensionLevel: { 2: 8, 3: -1 } });
    expect(updatedAgentIds).not.toContain("draft");
    const policies = listFleetGovernancePolicies(workspace);
    expect(policies.globalPolicy).toBeNull();
    expect(policies.byEnvironment.production?.minimumDimensionLevel).toEqual({ 2: 5, 3: 0 });
    // The owner already asks more of this agent than the policy does.
    const { guardrails } = getAgentPaths(workspace, "draft");
    writeFileSync(guardrails, YAML.stringify({ thresholds: { minIntegrityIndex: 0.9 }, notes: "kept" }));
    expect(tagFleetAgentEnvironment({ workspace, agentId: "draft", environment: "production" }).appliedPolicyId)
      .toBe("production-review");
    expect(YAML.parse(readFileSync(guardrails, "utf8"))).toMatchObject({ thresholds: { minIntegrityIndex: 0.9 }, notes: "kept",
      fleetPolicy: { policyId: "production-review", environment: "production", minimumIntegrityIndex: 0.6 } });
    const report = generateFleetComplianceReport({ workspace, format: "md", outFile: "compliance.md" });
    const text = readFileSync(report.outFile, "utf8");
    expect(text).toContain("production: production-review");
    expect(text).toContain("Global: none");
    expect(text).toContain("draft | production");
  } finally { lockVault(workspace); }
}, LOADED_MS);

test("only the newest supplied report per agent counts toward recovery of a breached objective", () => {
  freshHome(roots);
  const workspace = checkpointWorkspace(roots);
  try {
    initFleet(workspace, { orgName: "Test fleet" });
    const { sloId } = defineFleetSlo({ workspace, objective: "100% of dev agents must score L3+ on dimension 2" });
    const input = observedRunReport("default");
    const latest = { ...input, ts: input.ts + 1, runId: "latest", layerScores: [
      { layerName: "Leadership & Autonomy" as const, avgFinalLevel: 4, confidenceWeightedFinalLevel: 4 }
    ] };
    const before = buildFleetHealthDashboard({ workspace, reports: [input] });
    expect(before.overallSloStatus).toBe("BREACHED");
    const report = generateFleetComplianceReport({ workspace, format: "md", outFile: "breach.md" });
    const text = readFileSync(report.outFile, "utf8");
    expect(text).toContain(sloId + ": BREACHED");
    expect(text).toContain("[CRITICAL] SLO_BREACH");
    const recovered = buildFleetHealthDashboard({ workspace, reports: [input, latest, input] });
    expect(recovered.scoredAgentCount).toBe(1);
    expect(recovered.agents.find(a => a.agentId === "default")?.runId).toBe("latest");
    expect(recovered.overallSloStatus).toBe("HEALTHY");
    expect(recovered.alerts).toContainEqual(expect.objectContaining({ kind: "SLO_RECOVERY", sloId }));
  } finally { lockVault(workspace); }
}, LOADED_MS);

test("bad scope and invalid levels cannot silently become fleet objectives", () => {
  expect(() => normalizeFleetEnvironment("unlisted")).toThrow("Invalid environment");
  expect(() => parseFleetSloObjective("90% of dev agents must score L6+ on dimension 2")).toThrow("Invalid SLO objective");
});
