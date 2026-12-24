import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import YAML from "yaml";
import { afterEach, describe, expect, test, vi } from "vitest";
import { handleFleetRoute } from "../../src/api/fleetRouter.js";
import { applyDomainToAgent } from "../../src/domains/domainApply.js";
import { applyFleetGovernancePolicy, buildFleetHealthDashboard, defineFleetSlo, generateFleetComplianceReport, listFleetGovernancePolicies,
  listFleetSlos, tagFleetAgentEnvironment } from "../../src/fleet/governance.js";
import { getAgentPaths } from "../../src/fleet/paths.js";
import { buildAgentConfig, initFleet, initFleetAsync, loadAgentConfig, scaffoldAgent, verifyAgentConfigSignature, verifyFleetConfigSignature } from "../../src/fleet/registry.js";
import { addDelegationEdge, initTrustComposition, listDelegationEdges } from "../../src/fleet/trustComposition.js";
import { lockVault } from "../../src/vault/vault.js";
import { observedRunReport } from "../helpers/actionPolicyFixtures.js";
import { checkpointWorkspace, freshHome } from "../helpers/checkpointWorkspace.js";
import { testIndustryPackLicence } from "../helpers/industryPackLicence.js";
import { callRoute } from "../helpers/routeCall.js";

/** AMC writes these files back as a whole. One that it cannot read stays as it is, and the person reads which one it is. */
const LOADED_MS = 180_000;
const STATE = join(".amc", "fleet", "governance-state.json");
const OBJECTIVE = "90% of dev agents must score L3+ on dimension 2";
const POLICY = { policyId: "org", description: "Review required", minimumIntegrityIndex: 0.7 };
const roots: string[] = [], locks: string[] = [];
afterEach(() => {
  for (const workspace of locks.splice(0)) lockVault(workspace);
  vi.unstubAllEnvs();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function fleetWith(...agentIds: string[]): string {
  freshHome(roots);
  const workspace = checkpointWorkspace(roots);
  locks.push(workspace);
  initFleet(workspace, { orgName: "Test fleet" });
  for (const agentId of agentIds) scaffoldAgent(workspace, buildAgentConfig({ agentId, agentName: agentId, role: "helper", domain: "general",
    primaryTasks: ["file"], stakeholders: ["owner"], riskTier: "med", templateId: "openai", baseUrl: "https://model.invalid", routePrefix: "/model", auth: { type: "none" } }));
  return workspace;
}
function put(workspace: string, file: string, content: string): void {
  mkdirSync(dirname(join(workspace, file)), { recursive: true });
  writeFileSync(join(workspace, file), content);
}
const text = (workspace: string, file: string): string => readFileSync(join(workspace, file), "utf8");
const savedState = (workspace: string) => JSON.parse(text(workspace, STATE)) as Record<string, unknown>;
const agentFile = (agentId: string, name: "guardrails.yaml" | "agent.config.yaml"): string => join(".amc", "agents", agentId, name);
/** `amc <args>` from its source, as a person runs it in the folder. */
function amc(workspace: string, ...args: string[]): { status: number | null; said: string } {
  const home = process.env.AMC_HOME!;
  const run = spawnSync(process.execPath, ["--import", resolve("node_modules/tsx/dist/loader.mjs"), resolve("src/cli.ts"), ...args],
    { cwd: workspace, env: { ...process.env, NO_COLOR: "1", HOME: home, AMC_HOME: home }, encoding: "utf8", timeout: 120_000 });
  return { status: run.status, said: `${run.stdout}${run.stderr}` };
}

describe("the state of the fleet rules", () => {
  test.each([
    ["is cut off", '{ "slos": ['], ["is empty", ""], ["holds a list", "[]"], ["has a later format", '{ "schemaVersion": 2 }'],
    ["has an objective without its numbers", JSON.stringify({ schemaVersion: 1, slos: [{ sloId: "a", objective: OBJECTIVE }] })],
    ["has a policy without its name", JSON.stringify({ schemaVersion: 1, policies: { globalPolicy: { minimumIntegrityIndex: 0.9 }, byEnvironment: {} } })]
  ])("a file that %s stops every command that needs it, and stays as it is", async (_name, content) => {
    const workspace = fleetWith("alpha"), files = [agentFile("alpha", "guardrails.yaml"), agentFile("alpha", "agent.config.yaml")];
    const before = files.map((file) => text(workspace, file));
    put(workspace, STATE, content);
    const uses: Record<string, () => unknown> = {
      "slo define": () => defineFleetSlo({ workspace, objective: OBJECTIVE }), "slo list": () => listFleetSlos(workspace),
      "policy apply": () => applyFleetGovernancePolicy({ workspace, ...POLICY }), "policy list": () => listFleetGovernancePolicies(workspace),
      tag: () => tagFleetAgentEnvironment({ workspace, agentId: "alpha", environment: "production" }),
      health: () => buildFleetHealthDashboard({ workspace }), report: () => generateFleetComplianceReport({ workspace, outFile: "report.md", format: "md" })
    };
    for (const [name, use] of Object.entries(uses)) {
      expect(use, name).toThrow(`AMC cannot read ${STATE}: `);
      expect(text(workspace, STATE), name).toBe(content);
    }
    expect(files.map((file) => text(workspace, file))).toEqual(before);
    expect(existsSync(join(workspace, "report.md"))).toBe(false);

    const health = await callRoute(handleFleetRoute, workspace, "GET", "/api/v1/fleet/health");
    expect(health).toMatchObject({ handled: true, status: 409, json: { ok: false, code: "RESOURCE_UNREADABLE", error: expect.stringContaining("AMC left the file as it is.") } });
    expect(text(workspace, STATE)).toBe(content);
  }, LOADED_MS);

  test("a folder in the place of the file is named too", () => {
    const workspace = fleetWith();
    mkdirSync(join(workspace, STATE), { recursive: true });
    expect(() => listFleetSlos(workspace)).toThrow(`AMC cannot read ${STATE}: it cannot be opened. AMC left the file as it is.`);
  }, LOADED_MS);

  test("a file that is not there counts as empty, and everything AMC writes into it can be read again", async () => {
    const workspace = fleetWith("alpha"), now = Date.now();
    expect(listFleetSlos(workspace)).toEqual([]);
    expect(listFleetGovernancePolicies(workspace)).toEqual({ globalPolicy: null, byEnvironment: {} });
    const objective = defineFleetSlo({ workspace, objective: OBJECTIVE });
    const { policy } = applyFleetGovernancePolicy({ workspace, ...POLICY, minimumDimensionLevel: { 2: 3 }, enforcedGuardrails: { review: "always" } });
    const production = applyFleetGovernancePolicy({ workspace, policyId: "prod", description: "Production", environment: "production" });
    const run = observedRunReport("alpha"), good = buildFleetHealthDashboard({ workspace, reports: [run], nowTs: now });
    const worse = buildFleetHealthDashboard({ workspace, reports: [{ ...run, ts: run.ts + 1, integrityIndex: 0.3 }], nowTs: now + 1 });
    expect([good.alerts.map((row) => row.kind), worse.alerts.map((row) => row.kind)]).toEqual([["SLO_BREACH"], ["SLO_BREACH", "DRIFT"]]);
    expect(listFleetSlos(workspace)).toEqual([objective]);
    expect(listFleetGovernancePolicies(workspace)).toEqual({ globalPolicy: policy, byEnvironment: { production: production.policy } });
    const written = savedState(workspace);
    expect(written).toMatchObject({ baselineIntegrityIndex: 0.95, baselineSetTs: now, lastScores: { alpha: 0.3 }, lastSloStatus: { [objective.sloId]: "BREACHED" }, alerts: worse.alerts });

    // What a later version of AMC adds is not a mistake, and the next change keeps it.
    put(workspace, STATE, JSON.stringify({ ...written, later: { kept: true } }));
    defineFleetSlo({ workspace, objective: OBJECTIVE, sloId: objective.sloId });
    expect(savedState(workspace)).toEqual({ ...written, later: { kept: true }, slos: [{ ...objective, updatedTs: expect.any(Number) }] });
    expect(await callRoute(handleFleetRoute, workspace, "GET", "/api/v1/fleet/health")).toMatchObject({ status: 200, json: { ok: true, data: { agentCount: 2 } } });
  }, LOADED_MS);
});

describe("the rules an owner keeps for one agent", () => {
  const OWN = "honesty:\n  requireEvidenceRefs: true\nthresholds:\n  perTask: 3\n  minIntegrityIndex: 0.9\ngovernance:\n  contact: Ana\n";
  test.each([
    ["the same section twice", `${OWN}honesty:\n  requireEvidenceRefs: true\n`, "there is a mistake in line 8"],
    ["a line that is not finished", `${OWN}notes: "open\n`, "there is a mistake in line"],
    ["an unknown reference", `${OWN}notes: *missing\n`, "its content is damaged"],
    ["a list", "- honesty\n- thresholds\n", "it holds a list or plain text where named settings belong"],
    ["a section that is a list", "thresholds:\n  - 0.9\n", "thresholds has no value that AMC can use"],
    ["a number in quotation marks", 'thresholds:\n  minIntegrityIndex: "0.9"\n', "thresholds.minIntegrityIndex has no value that AMC can use"],
    ["a section that is plain text", "governance: strict\n", "governance has no value that AMC can use"]
  ])("%s: the policy leaves the file as it is, names it, and reaches the other agents", (_name, content, reason) => {
    const workspace = fleetWith("alpha", "beta"), file = agentFile("alpha", "guardrails.yaml"), config = text(workspace, agentFile("alpha", "agent.config.yaml"));
    put(workspace, file, content);
    const result = applyFleetGovernancePolicy({ workspace, ...POLICY });
    expect(result.updatedAgentIds).toEqual(["beta", "default"]);
    expect(result.notUpdated).toEqual([{ agentId: "alpha", file, reason: expect.stringContaining(reason) }]);
    expect(text(workspace, file)).toBe(content);
    expect(YAML.parse(text(workspace, agentFile("beta", "guardrails.yaml")))).toMatchObject({ fleetPolicy: { policyId: "org" } });
    expect(listFleetGovernancePolicies(workspace).globalPolicy?.policyId).toBe("org");

    expect(() => tagFleetAgentEnvironment({ workspace, agentId: "alpha", environment: "production" })).toThrow(`AMC cannot read ${file}: ${reason}`);
    expect([text(workspace, file), text(workspace, agentFile("alpha", "agent.config.yaml"))]).toEqual([content, config]);
  }, LOADED_MS);

  test("an agent whose settings cannot be read is named too, because AMC cannot say which environment it belongs to", () => {
    const workspace = fleetWith("alpha", "beta"), file = agentFile("alpha", "agent.config.yaml"), rules = text(workspace, agentFile("alpha", "guardrails.yaml"));
    put(workspace, file, "environment: production\nenvironment: staging\n");
    for (const environment of [undefined, "dev", "production"]) {
      const result = applyFleetGovernancePolicy({ workspace, ...POLICY, environment });
      expect(result.notUpdated).toEqual([{ agentId: "alpha", file, reason: expect.stringContaining("there is a mistake in line 2") }]);
      expect(result.updatedAgentIds).toEqual(environment === "production" ? [] : ["beta", "default"]);
    }
    expect(text(workspace, agentFile("alpha", "guardrails.yaml"))).toBe(rules);
  }, LOADED_MS);

  test.each([["is empty", ""], ["holds only a comment", "# later\n"]])("settings of an agent in a file that %s: the reason says that it is empty", (_name, content) => {
    const workspace = fleetWith("alpha", "beta"), file = agentFile("alpha", "agent.config.yaml");
    put(workspace, file, content);
    const result = applyFleetGovernancePolicy({ workspace, ...POLICY });
    expect(result.notUpdated).toEqual([{ agentId: "alpha", file, reason: `AMC cannot read ${file}: it is empty. AMC left the file as it is. Correct it or put back an earlier copy, then try again.` }]);
    expect(result.updatedAgentIds).toEqual(["beta", "default"]);
    expect(text(workspace, file)).toBe(content);
  }, LOADED_MS);

  test("a file that can be read keeps the owner's rules, their order and the higher number; an empty one counts as no rules", () => {
    const workspace = fleetWith("alpha", "beta"), rules = (agentId: string) => YAML.parse(text(workspace, agentFile(agentId, "guardrails.yaml"))) as Record<string, unknown>;
    put(workspace, agentFile("alpha", "guardrails.yaml"), OWN);
    put(workspace, agentFile("beta", "guardrails.yaml"), "# nothing yet\n");
    const result = applyFleetGovernancePolicy({ workspace, ...POLICY, enforcedGuardrails: { review: "always" } });
    expect(result).toMatchObject({ updatedAgentIds: ["alpha", "beta", "default"], notUpdated: [] });
    expect(rules("alpha")).toMatchObject({ honesty: { requireEvidenceRefs: true }, thresholds: { perTask: 3, minIntegrityIndex: 0.9 }, governance: { contact: "Ana", review: "always" } });
    expect(Object.keys(rules("alpha"))).toEqual(["honesty", "thresholds", "governance", "fleetPolicy"]);
    expect(rules("beta")).toMatchObject({ thresholds: { minIntegrityIndex: 0.7 }, governance: { review: "always" }, fleetPolicy: { policyId: "org", environment: "development" } });
  }, LOADED_MS);

  test("a folder without a letter or digit in its name is no agent: the policy reaches the others and names the folder", () => {
    const workspace = fleetWith("alpha"), folder = join(".amc", "agents", "---");
    mkdirSync(join(workspace, folder));
    const applied = applyFleetGovernancePolicy({ workspace, ...POLICY });
    expect(applied.updatedAgentIds).toEqual(["alpha", "default"]);
    expect(applied.notUpdated).toEqual([{ agentId: "---", file: folder, reason: expect.stringContaining(`The folder ${folder} has no letter from a to z and no digit in its name`) }]);
    expect(buildFleetHealthDashboard({ workspace }).agents.map((agent) => agent.agentId)).toEqual(["alpha", "default"]);
  }, LOADED_MS);

  test("an agent whose settings AMC cannot read has no known environment, and every answer about objectives names it", () => {
    const workspace = fleetWith("alpha", "beta"), file = agentFile("alpha", "agent.config.yaml");
    tagFleetAgentEnvironment({ workspace, agentId: "alpha", environment: "production" });
    tagFleetAgentEnvironment({ workspace, agentId: "beta", environment: "production" });
    defineFleetSlo({ workspace, objective: "90% of production agents must score L3+ on dimension 2", sloId: "prod" });
    put(workspace, file, "id: [");
    const health = buildFleetHealthDashboard({ workspace, reports: [observedRunReport("alpha"), observedRunReport("beta")] });
    expect(health.agents.map((agent) => [agent.agentId, agent.environment])).toEqual([["alpha", null], ["beta", "production"], ["default", "development"]]);
    expect(health.sloStatuses[0]).toMatchObject({ eligibleAgents: 1, agentsNotKnown: ["alpha"] });
    generateFleetComplianceReport({ workspace, outFile: "report.md", format: "md" });
    expect(text(workspace, "report.md")).toContain("| alpha | not known |");
    for (const words of [["fleet", "health"], ["fleet", "status"], ["fleet", "slo", "status"]]) {
      expect(amc(workspace, ...words).said, words.join(" ")).toContain("Environment not known: alpha. AMC cannot read the file agent.config.yaml there");
    }
  }, LOADED_MS);

  test("amc fleet policy apply names the agent and the file, says what to do, and ends with 1", () => {
    const workspace = fleetWith("alpha"), file = agentFile("alpha", "guardrails.yaml");
    const run = () => amc(workspace, "fleet", "policy", "apply", "--policy-id", "org", "--description", "Review required");
    const all = run();
    expect(all.status, all.said).toBe(0);
    expect(all.said).toContain("Agents updated: 2\n- alpha, default\n");
    put(workspace, file, OWN + OWN);
    const some = run();
    expect(some.status, some.said).toBe(1);
    expect(some.said).toContain("Agents updated: 1\n- default\n");
    expect(some.said).toMatch(/Not updated: alpha\. AMC cannot read .*guardrails\.yaml: there is a mistake in line 8\. .*Correct it or put back an earlier copy, then try again\./);
    expect(text(workspace, file)).toBe(OWN + OWN);
  }, LOADED_MS);

  test("amc fleet tag saves the owner and the environment together, or leaves the agent as it was", () => {
    const workspace = fleetWith("alpha"), config = agentFile("alpha", "agent.config.yaml"), rules = agentFile("alpha", "guardrails.yaml");
    const saved = () => [text(workspace, config), text(workspace, `${config}.sig`)], before = saved();
    const tag = (environment: string) => amc(workspace, "fleet", "tag", "alpha", "--owner", "Ana", "--env", environment);
    const refused = (environment: string, reason: string) => {
      const { status, said } = tag(environment);
      expect(status, said).toBe(1);
      expect(said).toContain(reason);
      expect(said).not.toContain("owned by");
      expect(saved()).toEqual(before);
    };
    refused("moon", "Invalid environment: moon. Use dev|staging|production.");
    put(workspace, STATE, '{ "slos": [');
    refused("staging", `AMC cannot read ${STATE}: its content is damaged.`);
    rmSync(join(workspace, STATE));
    applyFleetGovernancePolicy({ workspace, ...POLICY });
    const own = text(workspace, rules);
    put(workspace, rules, OWN + OWN);
    refused("staging", `AMC cannot read ${rules}: there is a mistake in line 8.`);

    put(workspace, rules, own);
    const { status, said } = tag("staging");
    expect(status, said).toBe(0);
    expect(said).toMatch(/Agent alpha is now owned by Ana\nAgent alpha tagged as staging\nConfig: .*agent\.config\.yaml\nSignature: .*agent\.config\.yaml\.sig\nApplied policy: org\n/);
    expect(loadAgentConfig(workspace, "alpha")).toMatchObject({ owner: "Ana", environment: "staging" });
    expect(verifyAgentConfigSignature(workspace, "alpha").valid).toBe(true);
  }, LOADED_MS);
});

describe("a starting file that a person filled in", () => {
  test("amc fleet init replaces only AMC's own starting file, and leaves another one as it is", async () => {
    freshHome(roots);
    const workspace = checkpointWorkspace(roots), file = join(".amc", "fleet.yaml"), kept = `${file} is there already with settings of its own, so AMC left it as it is.`;
    locks.push(workspace);
    // The folder has the file that AMC wrote for it, so the first name goes in. The same words again lose nothing.
    expect((await initFleetAsync(workspace, { orgName: "North Clinic" })).fleet.orgName).toBe("North Clinic");
    expect(initFleet(workspace, { orgName: "North Clinic" }).fleet.orgName).toBe("North Clinic");
    const saved = () => [text(workspace, file), text(workspace, `${file}.sig`)], before = saved();
    expect(() => initFleet(workspace)).toThrow(kept);
    await expect(initFleetAsync(workspace, { orgName: "South Clinic" })).rejects.toThrow(kept);
    expect(await callRoute(handleFleetRoute, workspace, "POST", "/api/v1/fleet/init", { org: "South Clinic" })).toMatchObject({ status: 409, json: { ok: false, error: expect.stringContaining(kept) } });
    expect(saved()).toEqual(before);
    expect(verifyFleetConfigSignature(workspace).valid).toBe(true);

    // A change that nobody signed yet is the owner's too.
    put(workspace, file, `# Ana looks after this\n${before[0]}`);
    expect(() => initFleet(workspace, { orgName: "North Clinic" })).toThrow("Change it there, then sign it with `amc fix-signatures`.");
    expect(saved()).toEqual([`# Ana looks after this\n${before[0]}`, before[1]]);
  }, LOADED_MS);

  test("amc fleet trust-init leaves declared delegations as they are", () => {
    const workspace = fleetWith("alpha", "beta"), file = join(".amc", "trust-composition.yaml");
    for (const _time of ["first", "again"]) expect(initTrustComposition(workspace).edges).toEqual([]);
    const edge = addDelegationEdge(workspace, { fromAgentId: "alpha", toAgentId: "beta", purpose: "letters" }), before = text(workspace, file);
    expect(() => initTrustComposition(workspace)).toThrow(`${file} is there already with settings of its own, so AMC left it as it is. See the delegations in it with \`amc fleet trust-edges\`.`);
    expect(text(workspace, file)).toBe(before);
    expect(listDelegationEdges(workspace)).toEqual([edge]);
  }, LOADED_MS);
});

test("a domain pack leaves rules that it cannot read as they are, before it writes anything else", async () => {
  const licence = testIndustryPackLicence(), workspace = mkdtempSync(join(tmpdir(), "amc-domain-rules-"));
  roots.push(workspace, licence.amcHome);
  vi.stubEnv("AMC_HOME", licence.amcHome);
  vi.stubEnv("AMC_INDUSTRY_PACKS_LICENSE_KEY", licence.licenseKey);
  const file = join(".amc", "guardrails.yaml"), apply = () => applyDomainToAgent({ agentId: "default", domain: "health", workspacePath: workspace });
  for (const content of ["- honesty\n", "just a note\n", "honesty: 1\nhonesty: 2\n"]) {
    put(workspace, file, content);
    await expect(apply(), content).rejects.toThrow(`AMC cannot read ${file}: `);
    expect(readFileSync(getAgentPaths(workspace, "default").guardrails, "utf8")).toBe(content);
    expect(existsSync(join(workspace, "AGENTS.md"))).toBe(false);
  }
  put(workspace, file, "honesty: 1\n");
  await apply();
  expect(YAML.parse(text(workspace, file))).toMatchObject({ honesty: 1, domainApply: { domain: "health" } });
}, LOADED_MS);
