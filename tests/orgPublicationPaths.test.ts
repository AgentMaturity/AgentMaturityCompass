import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { initWorkspace } from "../src/workspace.js";
import { buildAgentConfig, initFleet, scaffoldAgent } from "../src/fleet/registry.js";
import { orgAssignCli, orgCommitCliAsync, orgInitCli } from "../src/org/orgCli.js";
import { recomputeOrgScorecardsApiAsync } from "../src/org/orgApi.js";
import { prepareOrgCommitmentMirror } from "../src/org/orgPublication.js";
import { loadOrgConfig } from "../src/org/orgStore.js";
import { loadVerifiedLatestOrgScorecard, verifyLatestOrgScorecardSignature } from "../src/org/orgScorecard.js";
import { startStudioApiServer } from "../src/studio/studioServer.js";
import { readTransparencyEntries } from "../src/transparency/logChain.js";
import { pinWorkspaceMonitor } from "./helpers/trustContext.js";

const roots: string[] = [];
afterEach(() => { vi.unstubAllEnvs(); for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

function orgWorkspace(): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "amc-org-paths-")));
  roots.push(root);
  initWorkspace({ workspacePath: root, trustBoundaryMode: "isolated" });
  initFleet(root, { orgName: "Org Paths Fleet" });
  for (const agentId of ["default", "helper"]) {
    scaffoldAgent(root, buildAgentConfig({ agentId, agentName: `${agentId} Agent`, role: "assistant", domain: "engineering",
      primaryTasks: ["analysis"], stakeholders: ["owner"], riskTier: "med", templateId: "openai", baseUrl: "https://api.openai.com",
      routePrefix: "/openai", auth: { type: "bearer_env", env: "OPENAI_API_KEY" } }));
  }
  orgInitCli({ workspace: root, enterpriseName: "Acme" });
  orgAssignCli({ workspace: root, agentId: "default", nodeId: "enterprise", weight: 1 });
  return root;
}

describe("organisation scorecard issuance", () => {
  it("refuses a scorecard until the operator pins the monitor key, then signs one", async () => {
    const root = orgWorkspace();
    await expect(recomputeOrgScorecardsApiAsync({ workspace: root, window: "14d" }))
      .rejects.toThrow("Not clean enough to rely on (monitor-key-not-pinned)");
    expect(loadVerifiedLatestOrgScorecard(root).scorecard).toBeNull();
    pinWorkspaceMonitor(root);
    await recomputeOrgScorecardsApiAsync({ workspace: root, window: "14d" });
    expect(verifyLatestOrgScorecardSignature(root).valid).toBe(true);
    expect(loadVerifiedLatestOrgScorecard(root).scorecard?.nodes.map(node => node.nodeId)).toContain("enterprise");
  });
});

describe("organisation commitment publication", () => {
  it("writes the signed plan and an unsigned copy at the requested path", async () => {
    const root = orgWorkspace();
    pinWorkspaceMonitor(root);
    const out = await orgCommitCliAsync({ workspace: root, nodeId: "enterprise", days: 30, outFile: "exports/commit.md" });
    expect(existsSync(out.sigPath)).toBe(true);
    expect(readFileSync(join(root, "exports", "commit.md"), "utf8")).toBe(readFileSync(out.outPath, "utf8"));
    expect(readTransparencyEntries(root).some(entry => entry.type === "ORG_COMMITMENT_CREATED" && entry.artifact.id === out.commitId)).toBe(true);
  });

  it("refuses a copy that would overwrite the signature sidecar", () => {
    const root = orgWorkspace(), signed = join(root, ".amc", "org", "commitments", "enterprise", "plan.md");
    expect(() => prepareOrgCommitmentMirror(root, ".amc/org/commitments/enterprise/plan.md.sig", signed))
      .toThrow("org output copy overlaps the signed sidecar");
    expect(prepareOrgCommitmentMirror(root, undefined, signed).path).toBeNull();
  });
});

describe("studio organisation edits", () => {
  it("assigns an agent through the signed config, logs it and recomputes the scorecard", async () => {
    const root = orgWorkspace();
    pinWorkspaceMonitor(root);
    const token = "org-paths-admin-token";
    const runtime = await startStudioApiServer({ workspace: root, host: "127.0.0.1", port: 4463, token });
    try {
      const post = (body: unknown) => fetch(`${runtime.url}/org/assign`, { method: "POST",
        headers: { "x-amc-admin-token": token, "content-type": "application/json" }, body: JSON.stringify(body) });
      const missing = await post({ agentId: "helper" });
      expect(missing.status).toBe(400);
      expect(await missing.json()).toEqual({ error: "agentId and nodeId are required" });
      const response = await post({ agentId: "helper", nodeId: "enterprise", weight: 2 });
      expect(response.status).toBe(200);
      const body = await response.json() as { auditEventId: string };
      expect(body.auditEventId).toMatch(/\S/);
      expect(loadOrgConfig(root).memberships).toContainEqual(expect.objectContaining({ agentId: "helper", nodeIds: ["enterprise"], weight: 2 }));
      expect(readTransparencyEntries(root).some(entry => entry.type === "ORG_CONFIG_UPDATED" && entry.artifact.id === "assign_helper_enterprise")).toBe(true);
      expect(verifyLatestOrgScorecardSignature(root).valid).toBe(true);
    } finally { await runtime.close(); }
  });
});
