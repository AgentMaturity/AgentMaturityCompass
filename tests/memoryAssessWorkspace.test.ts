import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { handleMemoryRoute } from "../src/api/memoryRouter.js";
import { getAgentPaths } from "../src/fleet/paths.js";
import { assessAgentMemory, formatAgentMemory } from "../src/score/agentMemory.js";
import { initWorkspace } from "../src/workspace.js";
import { observedRunReport } from "./helpers/actionPolicyFixtures.js";
import { callRoute } from "./helpers/routeCall.js";
import { writeAnchoredRun } from "./helpers/sealedRun.js";

const root = mkdtempSync(join(tmpdir(), "amc-memory-assess-"));
beforeAll(() => {
  vi.stubEnv("HOME", root);
  vi.stubEnv("AMC_HOME", join(root, "amc-home"));
  initWorkspace({ workspacePath: root, trustBoundaryMode: "isolated" });
}, 60_000);
afterAll(() => { vi.unstubAllEnvs(); rmSync(root, { recursive: true, force: true }); });
const assess = (agentId: string) => callRoute(handleMemoryRoute, root, "GET", "/api/v1/memory/assess/" + encodeURIComponent(agentId));
function publish(agentId: string, scores: [string, unknown, unknown][], fields: Record<string, unknown> = {}, anchor = true) {
  const base = observedRunReport(agentId);
  const questionScores = scores.map(([questionId, finalLevel, evidenceEventIds]) => ({
    ...base.questionScores[0]!, questionId, finalLevel, evidenceEventIds,
  }));
  const report = { ...base, questionScores, runId: "run_" + agentId, ...fields };
  writeAnchoredRun(root, getAgentPaths(root, agentId).runsDir, report, { anchor });
}

describe("memory assessments through the API", () => {
  it("scores the named agent's three memory dimensions from its own diagnostic", async () => {
    publish("memory-strong", [["AMC-MEM-1.1", 5, ["ev-a"]], ["AMC-MEM-1.2", 4, ["ev-b"]], ["AMC-MEM-2.1", 3, ["ev-c"]]]);
    publish("memory-low", [["AMC-MEM-1.1", 0, ["ev-d"]], ["AMC-MEM-1.2", 5, []], ["AMC-HOQ-1", 5, ["ev-e"]]]);
    const strong = await assess("memory-strong");
    expect(strong.status).toBe(200);
    expect(strong.json?.data).toMatchObject({ outcome: "measured", runId: "run_memory-strong", agentId: "memory-strong",
      overallScore: 80, sampleSize: 3, persistenceLevel: 5, continuityLevel: 4, integrityLevel: 3, gaps: [] });
    const low = await assess("memory-low");
    expect(low.status).toBe(200);
    expect(low.json?.data).toMatchObject({ outcome: "measured", runId: "run_memory-low", agentId: "memory-low",
      overallScore: 0, sampleSize: 1, persistenceLevel: 0, continuityLevel: null, integrityLevel: null,
      gaps: ["Memory persistence below L3"] });
  });

  it("withholds a profile when there is no applicable, evidenced memory score", async () => {
    mkdirSync(getAgentPaths(root, "memory-empty").rootDir, { recursive: true });
    publish("unsupported", [["AMC-HOQ-1", 5, ["ev"]], ["AMC-MEM-1.1", 0, []],
      ["AMC-MEM-1.2", 4, "ev"], ["AMC-MEM-2.1", 5, [" "]], ["AMC-MEM-3.1", 5, ["ev"]]]);
    publish("inapplicable", [["AMC-MEM-2.1", 5, ["ev"]]], { questionApplicability: {
      status: "answered", notApplicable: [{ questionId: "AMC-MEM-2.1", title: "Integrity", reason: "Outside this assignment" }],
    } });
    for (const agentId of ["default", "memory-empty", "unsupported", "inapplicable"]) {
      const response = await assess(agentId);
      expect(response.status).toBe(200);
      expect(response.json?.data).toMatchObject({ agentId, outcome: "not_evaluated", overallScore: null, message: expect.stringMatching(/no .*evidence/i) });
      expect(response.json?.data).not.toHaveProperty("persistenceLevel");
    }
  });

  it("rejects unknown and path-like agent IDs", async () => {
    for (const id of ["nobody", "../default"]) {
      const response = await assess(id);
      expect(response.status).toBe(404);
      expect(response.json?.error).toMatch(/Agent not found/);
    }
  });

  it.each([
    ["foreign", { agentId: "different" }], ["invalid", { status: "INVALID" }], ["unchecked", { verificationPassed: "false" }],
    ["violated", { trustBoundaryViolated: true }], ["broken-scores", { questionScores: [null] }],
    ["broken-exclusions", { questionApplicability: {} }],
  ])("refuses the %s signed report", async (name, fields) => {
    const id = "memory-" + name;
    publish(id, [["AMC-MEM-1.1", 5, ["ev"]]], fields as Record<string, unknown>);
    const response = await assess(id);
    expect(response.status).toBe(200);
    expect(response.json?.data).toMatchObject({ agentId: id, outcome: "not_evaluated", overallScore: null, message: expect.stringMatching(/verify/i) });
  });

  it("withholds a profile for an import that performed no evaluation or an unanchored run", async () => {
    publish("non-evaluation", [["AMC-MEM-1.1", 5, ["ev"]]], { importProvenance: { evaluationPerformed: false } });
    expect((await assess("non-evaluation")).json?.data).toMatchObject({ outcome: "not_evaluated", overallScore: null, message: expect.stringMatching(/no .*evidence/i) });
    publish("unanchored", [["AMC-MEM-1.1", 5, ["ev"]]], {}, false);
    expect((await assess("unanchored")).json?.data).toMatchObject({ outcome: "not_evaluated", overallScore: null, message: expect.stringMatching(/verify/i) });
  });

  it("ignores malformed, out-of-range and historical rows without an evidence list", async () => {
    publish("invalid-rows", [["AMC-MEM-1.1", 7, ["ev"]], ["AMC-MEM-1.2", 2.5, ["ev"]],
      ["AMC-MEM-2.1", -1, ["ev"]], ["AMC-MEM-1.1", "4", ["ev"]], ["AMC-MEM-1.2", 5, undefined]]);
    expect((await assess("invalid-rows")).json?.data).toMatchObject({ outcome: "not_evaluated", overallScore: null });
  });

  it("fails closed for malformed import provenance", async () => {
    publish("malformed-import", [["AMC-MEM-1.1", 5, ["ev"]]], { importProvenance: { evaluationPerformed: "false" } });
    const response = await assess("malformed-import");
    expect(response.status).toBe(200);
    expect(response.json?.data).toMatchObject({ outcome: "not_evaluated", overallScore: null, message: expect.stringMatching(/verify/i) });
  });

  it("renders missing memory dimensions separately from a measured zero", () => {
    publish("partial-display", [["AMC-MEM-1.2", 0, ["ev-continuity"]]]);
    const text = formatAgentMemory(assessAgentMemory(root, "partial-display"));
    expect(text).toMatch(/Persistence:\s+not evaluated/);
    expect(text).toMatch(/Continuity:\s+L0/);
    expect(text).toMatch(/Integrity:\s+not evaluated/);
    expect(text).toContain("Gaps: Context continuity below L3");
  });
});
