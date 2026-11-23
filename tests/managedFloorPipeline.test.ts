/**
 * HP-22: the pipeline's and the approval gate's floor branches, in isolation (review L8: their coverage floors).
 * A READ_ONLY tool is normally neither bound nor asked; the organisation floor makes it both.
 */
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../src/managed/managedPaths.js", async () => (await import("./helpers/managedLayerPaths.js")).mockedManagedPaths());

import { isGated } from "../src/agent/approvalGate.js";
import { ToolPipeline } from "../src/tools/toolPipeline.js";
import { ToolRegistry, defineTool } from "../src/tools/toolRegistry.js";
import { initWorkspace } from "../src/workspace.js";
import { installLayer, removeLayer } from "./helpers/managedLayer.js";

const dirs: string[] = [];
afterEach(() => removeLayer());
afterAll(() => { while (dirs.length > 0) rmSync(dirs.pop()!, { recursive: true, force: true }); });

function pipeline(managed: string | null) {
  process.env.AMC_VAULT_PASSPHRASE ??= "managed-floor-pipeline-pass";
  const workspace = realpathSync(mkdtempSync(join(tmpdir(), "amc-hp22-pipe-")));
  dirs.push(workspace);
  initWorkspace({ workspacePath: workspace, trustBoundaryMode: "isolated" });
  const registry = new ToolRegistry();
  registry.define(defineTool({ name: "echo", actionClass: "READ_ONLY", description: "returns its argument",
    body: execution => ({ ok: true, output: String(execution.arguments.text ?? "") }) }));
  return new ToolPipeline({ registry, workspace, managedApproval: () => managed,
    authorizationContext: () => ({ sessionId: "floor-session", evidenceRefs: [] }) });
}

describe("the native pipeline under a floor-required class", () => {
  it("binds the call, asks for its own intent, and denies it without a signed approval, naming the floor", async () => {
    const floor = pipeline("managed-floor: approvals.requiredClasses names READ_ONLY (acme-eng #7)");
    expect(floor.authorizationIntent({ name: "echo", agentId: "a", arguments: { text: "x" }, requestedMode: "EXECUTE", parentToken: null })).not.toBeNull();
    const outcome = await floor.execute({ name: "echo", agentId: "a", arguments: { text: "x" }, requestedMode: "EXECUTE" });
    expect(outcome.denied?.reason).toMatch(/^approval_missing: managed-floor: approvals\.requiredClasses names READ_ONLY/);
  });

  it("leaves a READ_ONLY call unbound and unasked with no floor reason", async () => {
    const plain = pipeline(null);
    expect(plain.authorizationIntent({ name: "echo", agentId: "a", arguments: { text: "x" }, requestedMode: "EXECUTE", parentToken: null })).toBeNull();
    expect((await plain.execute({ name: "echo", agentId: "a", arguments: { text: "x" }, requestedMode: "EXECUTE" })).output).toBe("x");
  });
});

describe("the approval gate under a floor", () => {
  it("asks a floor class even where the gate's tool list or exemptions would skip it", () => {
    const narrowed = { actionClass: "WRITE_HIGH" as const, riskTier: "high" as const, toolNames: ["bash"], exemptToolNames: ["fs.read"] };
    expect(isGated(narrowed, "fs.read", "READ_ONLY")).toBe(false);
    installLayer({ approvals: { requiredClasses: ["READ_ONLY"] } });
    expect(isGated(narrowed, "fs.read", "READ_ONLY")).toBe(true);
  });
});
