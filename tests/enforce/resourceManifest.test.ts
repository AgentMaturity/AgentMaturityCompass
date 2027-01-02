import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import {
  buildEnforceResourceManifest,
  diffEnforceResourceManifests,
  applyEnforceResourceLifecycle,
  enforceResourceLifecycleContract,
  evaluateEnforceResourceLifecycle,
  inspectEnforceResource,
  listEnforceResourceHistory,
  listEnforceResources,
  loadEnforceResourceManifest,
  projectEnforceResourceLifecycleStatus,
  proposeEnforceResourceLifecycle,
  restoreEnforceResourceSnapshot,
  validateEnforceResourceLifecycle,
  verifyEnforceResourceManifest,
  writeEnforceResourceManifest
} from "../../src/enforce/resourceManifest.js";
import { getAgentPaths } from "../../src/fleet/paths.js";
import { buildAgentConfig, saveAgentConfig } from "../../src/fleet/registry.js";
import { writeTypedMultiAgentGraph } from "../../src/fleet/typedGraph.js";
import { verifyArtifactFileSignature } from "../../src/lifecycle/artifactSignature.js";
import { initWorkspace } from "../../src/workspace.js";

function withWorkspace(fn: (workspace: string) => void): void {
  const workspace = mkdtempSync(join(tmpdir(), "amc-enforce-resource-"));
  try {
    fn(workspace);
  } finally {
    rmSync(workspace, { recursive: true, force: true });
  }
}

describe("enforce resource manifest", () => {
  test("snapshots existing agent resources deterministically", () => {
    withWorkspace((workspace) => {
      const amc = join(workspace, ".amc");
      mkdirSync(amc, { recursive: true });
      writeFileSync(join(amc, "agent.config.yaml"), "id: default\nprovider: demo\n", { encoding: "utf8", flag: "w" });
      writeFileSync(join(amc, "guardrails.yaml"), "rules:\n  - allow\n", { encoding: "utf8", flag: "w" });

      const manifest = buildEnforceResourceManifest({
        workspace,
        agentId: "default",
        createdAt: new Date("2026-05-22T00:00:00Z")
      });

      expect(manifest.manifestId).toMatch(/^enforce-resources-/);
      expect(manifest.resourceCount).toBe(2);
      expect(manifest.resources.map((resource) => resource.path)).toEqual([
        ".amc/agent.config.yaml",
        ".amc/guardrails.yaml"
      ]);
      expect(manifest.resources.every((resource) => resource.digest)).toBe(true);
    });
  });

  test("writes latest and snapshot manifests", () => {
    withWorkspace((workspace) => {
      mkdirSync(join(workspace, ".amc"), { recursive: true });
      writeFileSync(join(workspace, ".amc", "prompt-addendum.md"), "Use approved tools only.\n", { encoding: "utf8", flag: "w" });

      const result = writeEnforceResourceManifest({ workspace, agentId: "default" });

      expect(existsSync(result.manifestPath)).toBe(true);
      expect(existsSync(result.snapshotPath)).toBe(true);
      expect(existsSync(result.snapshotBundlePath)).toBe(true);
      expect(result.manifestSigPath ? existsSync(result.manifestSigPath) : false).toBe(true);
      expect(result.snapshotSigPath ? existsSync(result.snapshotSigPath) : false).toBe(true);
      expect(existsSync(join(result.snapshotBundlePath, "files", ".amc", "prompt-addendum.md"))).toBe(true);
      const parsed = loadEnforceResourceManifest(result.manifestPath);
      expect(parsed.manifestId).toBe(result.manifest.manifestId);
      expect(JSON.parse(readFileSync(result.snapshotPath, "utf8")).manifestId).toBe(result.manifest.manifestId);
    });
  });

  test("lists and inspects resources from a manifest", () => {
    withWorkspace((workspace) => {
      mkdirSync(join(workspace, ".amc"), { recursive: true });
      writeFileSync(join(workspace, ".amc", "gatePolicy.json"), "{\"mode\":\"dry-run\"}\n", { encoding: "utf8", flag: "w" });
      writeEnforceResourceManifest({ workspace, agentId: "default" });

      const resources = listEnforceResources({ workspace, agentId: "default" });
      expect(resources.map((resource) => resource.id)).toEqual(["policy:.amc/gatePolicy.json"]);

      const inspected = inspectEnforceResource({ workspace, agentId: "default", selector: ".amc/gatePolicy.json" });
      expect(inspected.kind).toBe("policy");
      expect(inspected.path).toBe(".amc/gatePolicy.json");
    });
  });

  test("verify and diff detect resource changes", () => {
    withWorkspace((workspace) => {
      mkdirSync(join(workspace, ".amc"), { recursive: true });
      const guardrails = join(workspace, ".amc", "guardrails.yaml");
      writeFileSync(guardrails, "rules:\n  - allow\n", { encoding: "utf8", flag: "w" });
      const before = writeEnforceResourceManifest({ workspace, agentId: "default" });

      const initial = verifyEnforceResourceManifest({ workspace, agentId: "default" });
      expect(initial.valid).toBe(true);
      expect(initial.signature.valid).toBe(true);

      writeFileSync(guardrails, "rules:\n  - allow\n  - block-secret\n", { encoding: "utf8", flag: "w" });
      const verification = verifyEnforceResourceManifest({ workspace, agentId: "default" });
      expect(verification.valid).toBe(false);
      expect(verification.diff.changed.map((entry) => entry.id)).toEqual(["guardrail:.amc/guardrails.yaml"]);

      const after = buildEnforceResourceManifest({ workspace, agentId: "default" });
      const diff = diffEnforceResourceManifests(before.manifest, after);
      expect(diff.changed).toHaveLength(1);
      expect(diff.added).toHaveLength(0);
      expect(diff.removed).toHaveLength(0);
    });
  });

  test("restores mutable resources from a snapshot only when apply is set", () => {
    withWorkspace((workspace) => {
      mkdirSync(join(workspace, ".amc"), { recursive: true });
      const guardrails = join(workspace, ".amc", "guardrails.yaml");
      writeFileSync(guardrails, "rules:\n  - allow\n", { encoding: "utf8", flag: "w" });
      writeEnforceResourceManifest({ workspace, agentId: "default" });

      writeFileSync(guardrails, "rules:\n  - allow\n  - block-secret\n", { encoding: "utf8", flag: "w" });
      const dryRun = restoreEnforceResourceSnapshot({
        workspace,
        agentId: "default",
        resource: "guardrail:.amc/guardrails.yaml"
      });
      expect(dryRun.apply).toBe(false);
      expect(dryRun.entries).toEqual([
        expect.objectContaining({ id: "guardrail:.amc/guardrails.yaml", status: "would-restore" })
      ]);
      expect(readFileSync(guardrails, "utf8")).toContain("block-secret");

      const applied = restoreEnforceResourceSnapshot({
        workspace,
        agentId: "default",
        resource: "guardrail:.amc/guardrails.yaml",
        apply: true
      });
      expect(applied.entries).toEqual([
        expect.objectContaining({ id: "guardrail:.amc/guardrails.yaml", status: "restored" })
      ]);
      expect(applied.receiptPath ? existsSync(applied.receiptPath) : false).toBe(true);
      expect(applied.receiptSigPath ? existsSync(applied.receiptSigPath) : false).toBe(true);
      expect(applied.receiptPath ? verifyArtifactFileSignature({ workspace, path: applied.receiptPath }).valid : false).toBe(true);
      expect(readFileSync(guardrails, "utf8")).toBe("rules:\n  - allow\n");
      expect(verifyEnforceResourceManifest({ workspace, agentId: "default" }).valid).toBe(true);
    });
  });

  test("validates, proposes, evaluates, and applies resource lifecycle changes with signed receipts", () => {
    withWorkspace((workspace) => {
      mkdirSync(join(workspace, ".amc"), { recursive: true });
      const guardrails = join(workspace, ".amc", "guardrails.yaml");
      writeFileSync(guardrails, "rules:\n  - allow\n", { encoding: "utf8", flag: "w" });
      writeEnforceResourceManifest({ workspace, agentId: "default" });

      const initialValidation = validateEnforceResourceLifecycle({ workspace, agentId: "default" });
      expect(initialValidation.status).toBe("valid");
      expect(initialValidation.canApply).toBe(true);
      expect(initialValidation.gates.map((gate) => gate.id)).toContain("manifest-signature-valid");

      writeFileSync(guardrails, "rules:\n  - allow\n  - block-secret\n", { encoding: "utf8", flag: "w" });
      const proposal = proposeEnforceResourceLifecycle({ workspace, agentId: "default" });
      expect(proposal.dryRun).toBe(true);
      expect(proposal.diff.changed.map((entry) => entry.id)).toEqual(["guardrail:.amc/guardrails.yaml"]);
      expect(proposal.validation.status).toBe("requires-review");

      const evaluation = evaluateEnforceResourceLifecycle({ workspace, agentId: "default" });
      expect(evaluation.decision).toBe("review");
      expect(evaluation.canApply).toBe(true);

      const dryRun = applyEnforceResourceLifecycle({ workspace, agentId: "default", dryRun: true });
      expect(dryRun.applied).toBe(false);
      expect(dryRun.receiptPath).toBeNull();

      const applied = applyEnforceResourceLifecycle({ workspace, agentId: "default", dryRun: false });
      expect(applied.applied).toBe(true);
      expect(applied.acceptedManifest?.manifest.resourceCount).toBe(1);
      expect(applied.receiptPath ? existsSync(applied.receiptPath) : false).toBe(true);
      expect(applied.receiptSigPath ? existsSync(applied.receiptSigPath) : false).toBe(true);
      expect(applied.receiptPath ? verifyArtifactFileSignature({ workspace, path: applied.receiptPath }).valid : false).toBe(true);
      expect(verifyEnforceResourceManifest({ workspace, agentId: "default" }).valid).toBe(true);

      const history = listEnforceResourceHistory({ workspace, agentId: "default" });
      expect(history.some((entry) => entry.kind === "apply-receipt" && entry.signatureValid)).toBe(true);
      expect(history.some((entry) => entry.kind === "snapshot")).toBe(true);
    });
  });

  test("reviews a signature that verifies for its changed file and refuses any other", () => {
    withWorkspace((workspace) => {
      const before = process.env.AMC_VAULT_PASSPHRASE;
      process.env.AMC_VAULT_PASSPHRASE = "resource-manifest-signature-pass";
      try {
        initWorkspace({ workspacePath: workspace, agentId: "default", trustBoundaryMode: "isolated" });
        const agent = buildAgentConfig({ agentId: "default", agentName: "One name", role: "assistant", domain: "general", primaryTasks: ["support"], stakeholders: ["owner"],
          riskTier: "low", templateId: "custom", baseUrl: "http://127.0.0.1:9", routePrefix: "/custom", auth: { type: "none" } });
        saveAgentConfig(workspace, agent);
        writeEnforceResourceManifest({ workspace, agentId: "default" });
        const decision = () => evaluateEnforceResourceLifecycle({ workspace, agentId: "default" }).decision;
        expect(decision()).toBe("accept");
        const { agentConfig } = getAgentPaths(workspace, "default");
        writeFileSync(agentConfig, readFileSync(agentConfig, "utf8").replace("One name", "Edited name"));
        expect(decision()).toBe("block");
        saveAgentConfig(workspace, { ...agent, agentName: "Another name" });
        expect(decision()).toBe("review");
        const { agentConfigSig } = getAgentPaths(workspace, "default"), signed = readFileSync(agentConfigSig, "utf8");
        writeFileSync(agentConfigSig, signed.replace(/"signature":\s*"[^"]+"/, '"signature": "AAAA"'));
        expect(decision()).toBe("block");
        rmSync(agentConfigSig);
        expect(decision()).toBe("block");
      } finally {
        if (before === undefined) delete process.env.AMC_VAULT_PASSPHRASE;
        else process.env.AMC_VAULT_PASSPHRASE = before;
      }
    });
  });

  test("exposes the AMC-native resource lifecycle contract", () => {
    const contract = enforceResourceLifecycleContract();
    expect(contract.surface).toBe("Enforce");
    expect(contract.verbs).toEqual([
      "status",
      "list",
      "get",
      "snapshot",
      "diff",
      "validate",
      "propose",
      "evaluate",
      "apply",
      "restore",
      "rollback",
      "history",
      "contract"
    ]);
    expect(contract.resourceKinds).toContain("prompt");
    expect(contract.resourceKinds).toContain("tool");
    expect(contract.resourceKinds).toContain("policy");
    expect(contract.gates).toContain("immutable-resources-protected");
  });

  test("snapshots, verifies and restores a typed graph by the digest its manifest recorded", () => {
    withWorkspace((workspace) => {
      const resource = "graph:.amc/fleet/typed-graphs/default/latest.json";
      const graphPath = join(workspace, ".amc", "fleet", "typed-graphs", "default", "latest.json");
      const graph = (role: string) => ({
        schemaVersion: "2026-05-22",
        graphId: "g",
        createdAt: "2026-01-01T00:00:00Z",
        nodes: [{ nodeId: "a", agentId: "default", nodeType: "agent", role, inputs: [{ name: "i", schema: "text" }] }]
      });
      mkdirSync(join(workspace, ".amc"), { recursive: true });
      writeFileSync(join(workspace, ".amc", "guardrails.yaml"), "rules:\n  - allow\n", { encoding: "utf8", flag: "w" });
      const before = writeEnforceResourceManifest({ workspace, agentId: "default" });
      writeTypedMultiAgentGraph({ workspace, graph: graph("x") });

      writeEnforceResourceManifest({ workspace, agentId: "default" });
      expect(projectEnforceResourceLifecycleStatus({ workspace, agentId: "default" }).state).toBe("ACTIVE");

      writeTypedMultiAgentGraph({ workspace, graph: graph("y") });
      const restored = restoreEnforceResourceSnapshot({ workspace, agentId: "default", resource, apply: true });
      expect(restored.entries).toEqual([expect.objectContaining({ id: resource, status: "restored" })]);
      expect(JSON.parse(readFileSync(graphPath, "utf8")).nodes[0].role).toBe("x");

      const removed = restoreEnforceResourceSnapshot({
        workspace,
        agentId: "default",
        manifestPath: before.snapshotPath,
        resource,
        apply: true
      });
      expect(removed.entries).toEqual([expect.objectContaining({ id: resource, status: "removed" })]);
      expect(existsSync(graphPath)).toBe(false);
    });
  });

  test("another agent's typed graph leaves this agent's manifest current (A4 Aspire Build)", () => {
    withWorkspace((workspace) => {
      const graph = (agentId: string, role: string) => ({ schemaVersion: "2026-05-22", graphId: `a4-${agentId}`, createdAt: "2026-01-01T00:00:00Z",
        nodes: [{ nodeId: "agent", agentId, nodeType: "agent", role, inputs: [{ name: "i", schema: "text" }] }] });
      mkdirSync(join(workspace, ".amc"), { recursive: true });
      writeTypedMultiAgentGraph({ workspace, graph: graph("agent-b", "b") });
      writeEnforceResourceManifest({ workspace, agentId: "agent-b" });
      expect(projectEnforceResourceLifecycleStatus({ workspace, agentId: "agent-b" }).state).toBe("ACTIVE");

      writeTypedMultiAgentGraph({ workspace, graph: graph("agent-a", "a") });
      expect(projectEnforceResourceLifecycleStatus({ workspace, agentId: "agent-b" }).state).toBe("ACTIVE");
      expect(verifyEnforceResourceManifest({ workspace, agentId: "agent-b" }).valid).toBe(true);
      // The fleet file stays the newest graph written, as a view.
      expect(JSON.parse(readFileSync(join(workspace, ".amc", "fleet", "typed-graphs", "latest.json"), "utf8")).graphId).toBe("a4-agent-a");

      writeTypedMultiAgentGraph({ workspace, graph: graph("agent-b", "b2") });
      expect(projectEnforceResourceLifecycleStatus({ workspace, agentId: "agent-b" }).state).not.toBe("ACTIVE");
    });
  });
});

test("a changed gate policy needs review and a valid signature", async () => {
  const { defaultGatePolicy, writeSignedGatePolicy } = await import("../../src/ci/gate.js");
  withWorkspace(workspace => {
    const before = process.env.AMC_VAULT_PASSPHRASE;
    process.env.AMC_VAULT_PASSPHRASE = "gate-policy-fixture";
    try {
      const agentId = "default";
      initWorkspace({ workspacePath: workspace, agentId, trustBoundaryMode: "isolated" });
      const { gatePolicy: policyPath, gatePolicySig } = getAgentPaths(workspace, agentId);
      const write = (minOverall: number) => writeSignedGatePolicy({ workspace, policyPath, policy: { ...defaultGatePolicy(), minOverall } });
      const decision = () => evaluateEnforceResourceLifecycle({ workspace, agentId }).decision;
      write(3);
      writeEnforceResourceManifest({ workspace, agentId });
      expect(decision()).toBe("accept");
      write(4);
      expect(decision()).toBe("review");
      writeFileSync(gatePolicySig, "{}");
      expect(decision()).toBe("block");
      rmSync(gatePolicySig);
      expect(decision()).toBe("block");
    } finally {
      if (before === undefined) delete process.env.AMC_VAULT_PASSPHRASE;
      else process.env.AMC_VAULT_PASSPHRASE = before;
    }
  });
});
