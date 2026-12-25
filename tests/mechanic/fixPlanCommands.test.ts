import { spawnSync } from "node:child_process";
import { appendFileSync, readFileSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { afterEach, expect, test } from "vitest";
import { initComplianceMaps, loadComplianceMaps, verifyComplianceMapsSignature } from "../../src/compliance/complianceEngine.js";
import { getAgentPaths } from "../../src/fleet/paths.js";
import { buildAgentConfig, initFleet, scaffoldAgent, verifyFleetConfigSignature } from "../../src/fleet/registry.js";
import { buildAgentFixPlan } from "../../src/mechanic/agentFixPlan.js";
import { unifiedRun } from "../../src/unified/unifiedRun.js";
import { inspectUnifiedConfiguredSurfaces } from "../../src/unified/unifiedSurfaceInspection.js";
import { checkpointWorkspace } from "../helpers/checkpointWorkspace.js";

/** A person runs the commands of the plan as they stand, in a folder with two agents where the settings hold own words. */
const LOADED_MS = 400_000;
const FLEET = join(".amc", "fleet.yaml"), MAPS = join(".amc", "compliance-maps.yaml");
const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

function addAgent(workspace: string, agentId: string): void {
  scaffoldAgent(workspace, buildAgentConfig({ agentId, agentName: agentId, role: "helper", domain: "general", primaryTasks: ["letters"], stakeholders: ["owner"],
    riskTier: "med", templateId: "openai", baseUrl: "https://model.invalid", routePrefix: "/model", auth: { type: "none" } }));
}
function clinic(): string {
  const workspace = checkpointWorkspace(roots);
  for (const agentId of ["alpha", "beta"]) addAgent(workspace, agentId);
  initFleet(workspace, { orgName: "North Clinic" });
  const { mappings } = loadComplianceMaps(workspace).complianceMaps;
  initComplianceMaps(workspace, { complianceMaps: { version: 1, mappings: [{ ...mappings[0]!, id: "clinic_house_rule", category: "Ana's own rule" }, ...mappings] } });
  return workspace;
}
const saved = (workspace: string): string[] => [FLEET, MAPS].map((file) => readFileSync(join(workspace, file), "utf8"));
const area = async (workspace: string, name: string) => (await inspectUnifiedConfiguredSurfaces({ workspace, agentId: "alpha" })).find((row) => row.name === name)!;
/** Runs a command as printed, without a terminal. */
function amc(workspace: string, command: string): { status: number | null; said: string } {
  const out = spawnSync(process.execPath, ["--import", resolve("node_modules/tsx/dist/loader.mjs"), resolve("src/cli.ts"), ...command.split(" ").slice(1)],
    { cwd: workspace, env: { ...process.env, NO_COLOR: "1" }, input: "", encoding: "utf8", timeout: 180_000 });
  return { status: out.status, said: `amc ${command}\n${out.stdout}\n${out.stderr}` };
}
async function commandsOf(workspace: string): Promise<(surface: string) => string> {
  const result = await unifiedRun({ workspace, agentId: "alpha", window: "14d" });
  const { steps } = buildAgentFixPlan({ result, agentId: "alpha", hasVault: true, now: 0 });
  return (surface) => steps.find((step) => step.surface === surface)?.applyCommand ?? `no step for ${surface}`;
}

test("the steps of the plan run as printed for one of several agents, and signed settings keep the owner's words", async () => {
  const workspace = clinic(), before = saved(workspace), step = await commandsOf(workspace);
  for (const surface of ["Score", "Comply", "Fleet"]) {
    const { status, said } = amc(workspace, step(surface));
    expect(status, said).toBe(0);
  }
  expect(saved(workspace)).toEqual(before);
  expect(await area(workspace, "Fleet")).toMatchObject({ status: "success", score: 100 });

  // The passport step says that the rules for passports come first, once.
  for (const command of ["amc passport init", step("Passport")]) {
    const { status, said } = amc(workspace, command);
    expect(status, said).toBe(0);
  }
  expect(await area(workspace, "Passport")).toMatchObject({ status: "success", issues: [] });
}, LOADED_MS);

test("settings that changed after signing stay as the owner wrote them", async () => {
  const workspace = clinic();
  for (const file of [FLEET, MAPS]) appendFileSync(join(workspace, file), "# Ana: ask me first\n");
  const before = saved(workspace), step = await commandsOf(workspace);
  const fleet = amc(workspace, step("Fleet")), comply = amc(workspace, step("Comply"));
  expect(saved(workspace)).toEqual(before);
  expect(fleet.status, fleet.said).toBe(0);
  expect(verifyFleetConfigSignature(workspace).valid).toBe(true);
  // The same command signs the changed compliance rows as they stand, once the owner has read them.
  expect(step("Comply")).toBe("amc fix-signatures");
  expect(comply.status, comply.said).toBe(0);
  expect(verifyComplianceMapsSignature(workspace).valid).toBe(true);
}, LOADED_MS);

test("each area names the one command that comes next", async () => {
  const workspace = checkpointWorkspace(roots), next = async (name: string) => (await area(workspace, name)).nextCommand;
  expect(await next("Comply")).toBe("amc comply init --merge");
  expect(await next("Watch")).toBe("amc connect --agent alpha --mode supervise");
  expect(await next("Fleet")).toBe("amc agent add");
  for (const agentId of ["alpha", "beta"]) addAgent(workspace, agentId);
  expect(await next("Fleet")).toBe("amc fleet score --all");
  appendFileSync(getAgentPaths(workspace, "beta").agentConfig, "# changed\n");
  expect(await next("Fleet")).toBe("amc fix-signatures --agent beta");
  rmSync(join(workspace, `${FLEET}.sig`));
  expect(await next("Fleet")).toBe("amc fix-signatures");
  rmSync(join(workspace, FLEET));
  expect(await next("Fleet")).toBe("amc fleet init");
  initComplianceMaps(workspace);
  expect(await next("Comply")).toBe("amc comply report --framework EU_AI_ACT --agent alpha");
}, LOADED_MS);
