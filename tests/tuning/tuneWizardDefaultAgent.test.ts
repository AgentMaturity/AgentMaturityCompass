import { existsSync, readFileSync, renameSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { getAgentPaths } from "../../src/fleet/paths.js";
import { runTuneWizard } from "../../src/tuning/tuneWizard.js";
import { lockVault } from "../../src/vault/vault.js";
import { initWorkspace } from "../../src/workspace.js";
import { cleanupMemoryFixtures, diagnosticReport, memoryWorkspace } from "../helpers/reasoningMemoryFixture.js";
import { writeAnchoredRun } from "../helpers/sealedRun.js";

const LOADED_MS = 120_000;
const actions = vi.hoisted(() => [] as string[]);
vi.mock("inquirer", () => ({ default: { prompt: async () => ({ action: actions.shift() }) } }));
afterEach(cleanupMemoryFixtures);

test("the default agent can add missing checks and compliance rules without duplicating a prompt or recreating a missing graph", async () => {
  const workspace = memoryWorkspace();
  vi.stubEnv("AMC_CREDENTIALS_FILE", join(workspace, "credentials.yaml"));
  vi.stubEnv("AMC_AGENT_ID", undefined);
  initWorkspace({ workspacePath: workspace, trustBoundaryMode: "isolated" });
  try {
    const paths = getAgentPaths(workspace, "default");
    writeAnchoredRun(workspace, paths.runsDir, diagnosticReport());
    renameSync(paths.evalHarness, paths.evalHarness + ".old");
    actions.push("B", "D");
    const plan = await runTuneWizard(workspace, "default");
    expect(plan.summary[0]).toContain("AMC-1.1");
    expect(readFileSync(paths.evalHarness, "utf8")).toContain("tuning-amc-1.1");
    expect(readFileSync(paths.guardrails, "utf8")).toContain("compliance_permissions_enforced");
    renameSync(paths.contextGraph, paths.contextGraph + ".old");
    actions.push("E", "F", "E", "F");
    await runTuneWizard(workspace, "default");
    await runTuneWizard(workspace, "default");
    expect(readFileSync(paths.promptAddendum, "utf8").match(/## Tune AMC-1\.1/g)).toHaveLength(1);
    expect(existsSync(paths.contextGraph)).toBe(false);
    expect(actions).toHaveLength(0);
  } finally { lockVault(workspace); }
}, LOADED_MS);
