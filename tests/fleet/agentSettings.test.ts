import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { afterEach, describe, expect, test, vi } from "vitest";
import YAML from "yaml";
import { handleFleetRoute } from "../../src/api/fleetRouter.js";
import { applyDomainToAgent } from "../../src/domains/domainApply.js";
import { setAgentOwner } from "../../src/fleet/fleetActions.js";
import { applyFleetGovernancePolicy, tagFleetAgentEnvironment } from "../../src/fleet/governance.js";
import { getAgentPaths } from "../../src/fleet/paths.js";
import { initFleet, loadAgentConfig, scaffoldAgentAsync, signAgentConfig, updateAgentProvider, verifyAgentConfigSignature } from "../../src/fleet/registry.js";
import { setMode } from "../../src/mode/mode.js";
import { lockVault } from "../../src/vault/vault.js";
import { checkpointWorkspace, freshHome } from "../helpers/checkpointWorkspace.js";
import { testIndustryPackLicence } from "../helpers/industryPackLicence.js";
import { callRoute } from "../helpers/routeCall.js";

/** An agent is added with its name alone. What its owner writes into its files stays there when AMC changes a value beside it. */
const LOADED_MS = 180_000;
const roots: string[] = [], locks: string[] = [];
afterEach(() => {
  for (const workspace of locks.splice(0)) lockVault(workspace);
  vi.unstubAllEnvs();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
function fleet(): string {
  freshHome(roots);
  const workspace = checkpointWorkspace(roots);
  locks.push(workspace);
  initFleet(workspace, { orgName: "Test fleet" });
  return workspace;
}
const add = (workspace: string, body: unknown) => callRoute(handleFleetRoute, workspace, "POST", "/api/v1/fleet/agents", body);

describe("adding an agent over the API", () => {
  test("needs only a name, takes the usual address and key of the AI service, and signs the settings", async () => {
    const workspace = fleet();
    expect(await add(workspace, { agentId: "Letter Writer" })).toMatchObject({ status: 201, json: { ok: true, data: { created: true, agentId: "letter-writer" } } });
    expect(verifyAgentConfigSignature(workspace, "letter-writer").valid).toBe(true);
    expect(loadAgentConfig(workspace, "letter-writer")).toMatchObject({ agentName: "Letter Writer", riskTier: "med", primaryTasks: ["not described yet"], provider: { templateId: "custom", auth: { type: "none" } } });
    expect((await add(workspace, { agentId: "billing", templateId: "openai", role: "clerk", riskTier: "high" })).status).toBe(201);
    expect(loadAgentConfig(workspace, "billing")).toMatchObject({ role: "clerk", riskTier: "high",
      provider: { templateId: "openai", baseUrl: "https://api.openai.com", routePrefix: "/openai", auth: { type: "bearer_env", env: "OPENAI_API_KEY" } } });
  }, LOADED_MS);

  test("says what is wrong with the request, and never replaces an agent", async () => {
    const workspace = fleet();
    for (const [body, words] of [[{}, "agentId required"], [{ agentId: "///" }, "agentId needs a letter or a digit"], [{ agentId: "a", templateId: "generic" }, "templateId has to be one of: openai, "],
      [{ agentId: "a", riskTier: "huge" }, "riskTier has to be low, med, high or critical"], [{ agentId: "a", baseUrl: "somewhere" }, "baseUrl has to be an address"], [{ agentId: "a", routePrefix: "x" }, "routePrefix has to start with /"],
      [{ agentId: "a", baseUrl: "file:///etc" }, "baseUrl has to be an address"], [{ agentId: "a", agentName: 5 }, "agentName has to be text"], [{ agentId: "a", role: " " }, "role cannot be empty"],
      [{ agentId: "a", domain: "a\nb" }, "domain has to be one line of plain text"], [null, "The body has to be a JSON object"]] as const) {
      expect(await add(workspace, body), JSON.stringify(body)).toMatchObject({ status: 400, json: { ok: false, error: expect.stringContaining(words) } });
    }
    await add(workspace, { agentId: "billing", role: "clerk" });
    const { agentConfig } = getAgentPaths(workspace, "billing"), before = readFileSync(agentConfig, "utf8");
    expect(await add(workspace, { agentId: "Billing" })).toMatchObject({ status: 409, json: { code: "AGENT_EXISTS" } });
    expect(await add(workspace, { agentId: "default" })).toMatchObject({ status: 409 });
    setMode(workspace, "agent");
    expect(await add(workspace, { agentId: "other" })).toMatchObject({ status: 403, json: { code: "AGENT_MODE", error: "AMC is running for agents. Open it in owner mode." } });
    expect(readFileSync(agentConfig, "utf8")).toBe(before);
  }, LOADED_MS);
});

describe("what an owner wrote", () => {
  test("stays in the settings of an agent, and the file is signed again", async () => {
    const workspace = fleet();
    await add(workspace, { agentId: "billing", templateId: "azure_openai" });
    const { agentConfig } = getAgentPaths(workspace, "billing");
    writeFileSync(agentConfig, `# Ana looks after this\n${readFileSync(agentConfig, "utf8").replace("role: assistant", "role: assistant # agreed in June")}phone: 12\nnotes:\n  - call Ana first # not before nine\n`);
    signAgentConfig(workspace, "billing");
    const kept = (): string => {
      const text = readFileSync(agentConfig, "utf8");
      for (const own of ["# Ana looks after this\n", "role: assistant # agreed in June\n", "phone: 12\n", "  - call Ana first # not before nine\n"]) expect(text).toContain(own);
      expect(verifyAgentConfigSignature(workspace, "billing").valid).toBe(true);
      return text;
    };
    tagFleetAgentEnvironment({ workspace, agentId: "billing", environment: "production" });
    expect(kept()).toContain("environment: production\n");
    setAgentOwner(workspace, "billing", "Ana");
    expect(kept()).toContain("owner: Ana\n");
    const { provider } = loadAgentConfig(workspace, "billing");
    expect(provider.auth).toHaveProperty("header");
    updateAgentProvider(workspace, "billing", { ...provider, auth: { type: "bearer_env", env: "OTHER_KEY" } });
    expect(YAML.parse(kept()).provider.auth).toEqual({ type: "bearer_env", env: "OTHER_KEY" });
    await scaffoldAgentAsync(workspace, { ...loadAgentConfig(workspace, "billing"), domain: "health" });
    expect(kept()).toContain("domain: health\n");
  }, LOADED_MS);

  test("stays in guardrails.yaml with a heading that is still empty and a part that is used in two places", () => {
    const workspace = fleet(), file = getAgentPaths(workspace, "default").guardrails;
    writeFileSync(file, "shared: &low\n  minIntegrityIndex: 0.4 # low for now\nthresholds: *low\ngovernance: # Ana fills this in\n");
    expect(applyFleetGovernancePolicy({ workspace, policyId: "org", description: "Review", minimumIntegrityIndex: 0.7, enforcedGuardrails: { review: "always" } }).notUpdated).toEqual([]);
    const text = readFileSync(file, "utf8");
    for (const own of ["# low for now", "# Ana fills this in"]) expect(text).toContain(own);
    expect(YAML.parse(text)).toMatchObject({ shared: { minIntegrityIndex: 0.4 }, thresholds: { minIntegrityIndex: 0.7 }, governance: { review: "always" } });
  }, LOADED_MS);

  test("stays in guardrails.yaml when a fleet policy or an industry pack is added", async () => {
    const workspace = fleet(), file = getAgentPaths(workspace, "default").guardrails, licence = testIndustryPackLicence();
    roots.push(licence.amcHome);
    const own = ["# Ana looks after this\n", "  requireEvidenceRefs: false # agreed in June\n", "  - id: ana:1 # my note\n"];
    writeFileSync(file, `${own[0]}honesty:\n${own[1]}thresholds:\n  minIntegrityIndex: 0.5 # low for now\ndomainRuleProposals:\n${own[2]}`);
    applyFleetGovernancePolicy({ workspace, policyId: "org", description: "Review required", minimumIntegrityIndex: 0.7 });
    vi.stubEnv("AMC_HOME", licence.amcHome);
    vi.stubEnv("AMC_INDUSTRY_PACKS_LICENSE_KEY", licence.licenseKey);
    await applyDomainToAgent({ agentId: "default", domain: "health", workspacePath: workspace });
    const text = readFileSync(file, "utf8");
    for (const line of [...own, "  minIntegrityIndex: 0.7 # low for now\n"]) expect(text).toContain(line);
    expect(YAML.parse(text)).toMatchObject({ honesty: { requireEvidenceRefs: false }, fleetPolicy: { policyId: "org" }, domainApply: { domain: "health" } });
    expect(YAML.parse(text).domainRuleProposals.length).toBeGreaterThan(1);
  }, LOADED_MS);
});

test.each(["unsigned", "edited", "resigned"])("the agent update checks the file reviewed by the owner (%s)", async state => {
  const { saveAgentConfig, signedAgentConfig } = await import("../../src/fleet/registry.js");
  const workspace = fleet(), id = "reports";
  await add(workspace, { agentId: id, templateId: "openai" });
  const { agentConfig, agentConfigSig } = getAgentPaths(workspace, id);
  const { config, seen } = signedAgentConfig(workspace, id);
  if (state === "unsigned") rmSync(agentConfigSig);
  else writeFileSync(agentConfig, readFileSync(agentConfig, "utf8") + "\n# reviewed separately\n");
  const before = readFileSync(agentConfig);
  if (state === "resigned") {
    signAgentConfig(workspace, id);
    expect(() => saveAgentConfig(workspace, config, seen)).toThrow(/changed|different/i);
    expect(verifyAgentConfigSignature(workspace, id).valid).toBe(true);
  } else {
    expect(() => signedAgentConfig(workspace, id)).toThrow("fix-signatures --agent reports");
    expect(() => updateAgentProvider(workspace, id, config.provider)).toThrow("fix-signatures --agent reports");
  }
  expect(readFileSync(agentConfig)).toEqual(before);
});
