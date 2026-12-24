import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, test, vi } from "vitest";
import YAML from "yaml";
import { adaptersInitCli, adaptersInitCliAsync } from "../src/adapters/adapterCli.js";
import { handleAdaptersRoute } from "../src/api/adaptersRouter.js";
import { handleAssuranceRoute } from "../src/api/assuranceRouter.js";
import { handleComplianceRoute } from "../src/api/complianceRouter.js";
import { handleGatewayRoute } from "../src/api/gatewayRouter.js";
import { handleGovernorRoute } from "../src/api/governorRouter.js";
import { handleToolsRoute } from "../src/api/toolsRouter.js";
import { initAssurancePolicy, initAssurancePolicyAsync } from "../src/assurance/assurancePolicyStore.js";
import { auditInitForApi, auditInitForApiAsync } from "../src/audit/auditApi.js";
import { initBenchPolicy, initBenchPolicyAsync } from "../src/bench/benchPolicyStore.js";
import { initBudgets, initBudgetsAsync } from "../src/budgets/budgets.js";
import { initCanon, initCanonAsync } from "../src/canon/canonLoader.js";
import { initCgxPolicy, initCgxPolicyAsync } from "../src/cgx/cgxStore.js";
import { initComplianceMapsCli, initComplianceMapsCliAsync } from "../src/compliance/complianceCli.js";
import { initDiagnosticBank, initDiagnosticBankAsync } from "../src/diagnostic/bank/bankLoader.js";
import { federateInitCli, federateInitCliAsync } from "../src/federation/federationCli.js";
import { initForecastPolicy } from "../src/forecast/forecastEngine.js";
import { initForecastPolicyAsync } from "../src/forecast/forecastPublication.js";
import { initGatewayConfig, initGatewayConfigAsync, loadGatewayConfig, presetGatewayConfigForProvider } from "../src/gateway/config.js";
import { defaultActionPolicy, initActionPolicy, initActionPolicyAsync } from "../src/governor/actionPolicyStore.js";
import { initIntegrationsConfig, initIntegrationsConfigAsync } from "../src/integrations/integrationStore.js";
import { initMechanicTargets, initMechanicTargetsAsync } from "../src/mechanic/targetsStore.js";
import { initMechanicWorkspace, initMissingMechanicFiles } from "../src/mechanic/mechanicApi.js";
import { initMechanicWorkspaceAsync } from "../src/mechanic/mechanicSettingsPublication.js";
import { initMechanicTuning, initMechanicTuningAsync, loadMechanicTuning, saveMechanicTuning } from "../src/mechanic/tuningStore.js";
import { configureCircuitBreaker, getCircuitBreakerPolicy, initCircuitBreakerPolicy } from "../src/ops/circuitBreaker.js";
import { initOpsPolicy, initOpsPolicyAsync } from "../src/ops/policy.js";
import { initOutcomeContract, initOutcomeContractAsync } from "../src/outcomes/outcomeContractEngine.js";
import { startingToolsConfig, withWorkingYes } from "../src/setup/startingRules.js";
import { initToolsConfig, initToolsConfigAsync } from "../src/toolhub/toolhubValidators.js";
import { initTransformMap, initTransformMapAsync } from "../src/transformation/transformPlanner.js";
import { initTrustConfig, initTrustConfigAsync } from "../src/trust/trustConfig.js";
import { sha256Hex } from "../src/utils/hash.js";
import { STARTING_TEXTS } from "../src/utils/startingTexts.js";
import { valueContractInitForApi, valueContractInitForApiAsync, valueInitForApi, valueInitForApiAsync } from "../src/value/valueApi.js";
import { lockVault, unlockVault } from "../src/vault/vault.js";
import { checkpointWorkspace, freshHome } from "./helpers/checkpointWorkspace.js";
import { callRoute } from "./helpers/routeCall.js";

/** A command that starts a settings file writes it once. Afterwards the file is its owner's, together with its signature. */
const LOADED_MS = 240_000, PASSPHRASE = "starting-files-fixture";
const roots: string[] = [], locks: string[] = [];
afterEach(() => {
  for (const workspace of locks.splice(0)) lockVault(workspace);
  vi.unstubAllEnvs();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
function folder(): string {
  vi.stubEnv("AMC_VAULT_PASSPHRASE", PASSPHRASE);
  freshHome(roots);
  const workspace = checkpointWorkspace(roots);
  locks.push(workspace);
  unlockVault(workspace, PASSPHRASE);
  return workspace;
}
const text = (workspace: string, file: string): string => readFileSync(join(workspace, file), "utf8");
const pair = (workspace: string, file: string) => [text(workspace, file), existsSync(join(workspace, `${file}.sig`)) ? text(workspace, `${file}.sig`) : null];

type Start = (workspace: string) => unknown;
const agent = { scopeType: "AGENT", scopeId: "default", type: "support-agent" } as const, whole = { type: "WORKSPACE", id: "workspace" } as const;
const breaker: Start = (ws) => { const before = getCircuitBreakerPolicy(); try { initCircuitBreakerPolicy(ws, configureCircuitBreaker({ globalTimeoutMs: 10_000, failureThreshold: 5 })); } finally { configureCircuitBreaker(before); } };
/** Command, the files that it starts, how the terminal starts them and how a program that uses AMC does. */
const COMMANDS: ReadonlyArray<readonly [string, readonly string[], Start, Start]> = [
  ["adapters init", ["adapters.yaml"], (ws) => adaptersInitCliAsync(ws), adaptersInitCli],
  ["assurance init", ["assurance/policy.yaml"], (ws) => initAssurancePolicyAsync(ws), initAssurancePolicy],
  ["audit init", ["audit/policy.yaml", "audit/maps/builtin.yaml", "audit/maps/active.yaml"], (ws) => auditInitForApiAsync(ws), auditInitForApi],
  ["bench init", ["bench/policy.yaml"], (ws) => initBenchPolicyAsync(ws), initBenchPolicy],
  ["budgets init", ["budgets.yaml"], (ws) => initBudgetsAsync(ws, "default"), (ws) => initBudgets(ws, "default")],
  ["canon init", ["canon/canon.yaml"], (ws) => initCanonAsync(ws), initCanon],
  ["cgx init", ["cgx/policy.yaml"], (ws) => initCgxPolicyAsync(ws), initCgxPolicy],
  ["compliance init", ["compliance-maps.yaml"], (ws) => initComplianceMapsCliAsync(ws), initComplianceMapsCli],
  ["diagnostic bank init", ["diagnostic/bank/bank.yaml"], (ws) => initDiagnosticBankAsync(ws), initDiagnosticBank],
  ["federate init", ["federation/federation.yaml"], (ws) => federateInitCliAsync({ workspace: ws, orgName: "North" }), (ws) => federateInitCli({ workspace: ws, orgName: "North" })],
  ["forecast init", ["forecast/policy.yaml"], (ws) => initForecastPolicyAsync(ws), initForecastPolicy],
  ["gateway init", ["gateway.yaml"], (ws) => initGatewayConfigAsync(ws, presetGatewayConfigForProvider("Local OpenAI-compatible (vLLM/LM Studio/etc)"), true), initGatewayConfig],
  ["integrations init", ["integrations.yaml"], (ws) => initIntegrationsConfigAsync(ws), initIntegrationsConfig],
  ["ops circuit-breaker-init", ["circuit-breaker-policy.yaml"], breaker, breaker],
  ["ops init", ["ops-policy.yaml"], (ws) => initOpsPolicyAsync(ws), initOpsPolicy],
  ["outcomes init", ["outcomes/contract.yaml"], (ws) => initOutcomeContractAsync(ws), initOutcomeContract],
  ["policy action init", ["action-policy.yaml"], (ws) => initActionPolicyAsync(ws), (ws) => initActionPolicy(ws)],
  ["tools init", ["tools.yaml"], (ws) => initToolsConfigAsync(ws), (ws) => initToolsConfig(ws)],
  ["transform init", ["transform-map.yaml"], (ws) => initTransformMapAsync(ws), initTransformMap],
  ["trust init", ["trust.yaml"], (ws) => initTrustConfigAsync(ws), initTrustConfig],
  ["value init", ["value/policy.yaml", "value/contracts/workspace.yaml"], (ws) => valueInitForApiAsync(ws), valueInitForApi],
  ["value contract init", ["value/contracts/agents/default.yaml"], (ws) => valueContractInitForApiAsync({ workspace: ws, ...agent }), (ws) => valueContractInitForApi({ workspace: ws, ...agent })],
  ["mechanic targets init", ["mechanic/targets.yaml"], (ws) => initMechanicTargetsAsync({ workspace: ws, scope: whole, mode: "DESIRED" }), (ws) => initMechanicTargets({ workspace: ws, scope: whole, mode: "DESIRED" })],
  ["mechanic tuning init", ["mechanic/tuning.yaml"], (ws) => initMechanicTuningAsync({ workspace: ws, scope: whole }), (ws) => initMechanicTuning({ workspace: ws, scope: whole })]
];

describe("a command that starts a settings file", () => {
  test.each(COMMANDS)("amc %s writes a missing file, writes its own text again, and keeps the owner's", async (_name, names, terminal, program) => {
    const workspace = folder(), files = names.map((name) => join(".amc", name));
    for (const start of [terminal, program, terminal]) await start(workspace);
    for (const file of files) {
      const kept = `${file} is there already with settings of its own, so AMC left it as it is.`, started = files.map((name) => pair(workspace, name));
      writeFileSync(join(workspace, file), `# Ana looks after this\n${text(workspace, file)}`);
      const owned = files.map((name) => pair(workspace, name));
      for (const start of [terminal, program]) await expect((async () => start(workspace))()).rejects.toThrow(kept);
      expect(files.map((name) => pair(workspace, name))).toEqual(owned);

      // Moving the file away is the way back to AMC's own text, and the command says so.
      renameSync(join(workspace, file), join(workspace, "ana.yaml"));
      await terminal(workspace);
      expect(text(workspace, file).split("\n").length).toBeGreaterThan(1);
      expect(text(workspace, "ana.yaml")).toBe(owned[files.indexOf(file)]![0]);
      expect(started[files.indexOf(file)]![0]).not.toBe("");
    }
  }, LOADED_MS);

  test("a file with the text of another version of AMC is brought up to date", async () => {
    const workspace = folder(), rules = join(".amc", "action-policy.yaml"), tools = join(".amc", "tools.yaml"), now = [pair(workspace, rules)[0], pair(workspace, tools)[0]];
    initActionPolicy(workspace, withWorkingYes(defaultActionPolicy()));
    initToolsConfig(workspace, startingToolsConfig());
    expect([text(workspace, rules), text(workspace, tools)]).not.toEqual(now);
    await initActionPolicyAsync(workspace);
    await initToolsConfigAsync(workspace);
    expect([text(workspace, rules), text(workspace, tools)]).toEqual(now);

    // A provider that was chosen from the list can be chosen again. The address of an own server is the owner's word.
    await initGatewayConfigAsync(workspace, presetGatewayConfigForProvider("Anthropic"), true);
    await initGatewayConfigAsync(workspace, presetGatewayConfigForProvider("OpenAI"), true);
    const own = loadGatewayConfig(workspace), [name] = Object.keys(own.upstreams);
    own.upstreams[name!]!.baseUrl = "https://model.north.example";
    await initGatewayConfigAsync(workspace, own);
    await expect(initGatewayConfigAsync(workspace, presetGatewayConfigForProvider("OpenAI"), true)).rejects.toThrow("so AMC left it as it is. Change it there, then sign it with `amc fix-signatures`.");
    expect(loadGatewayConfig(workspace).upstreams[name!]!.baseUrl).toBe("https://model.north.example");
  }, LOADED_MS);

  test("amc federate init keeps the id that partners know this workspace by", async () => {
    const workspace = folder(), file = join(".amc", "federation", "federation.yaml");
    await federateInitCliAsync({ workspace, orgName: "North" });
    const first = text(workspace, file);
    await federateInitCliAsync({ workspace, orgName: "North" });
    expect(text(workspace, file)).toBe(first);
    await expect(federateInitCliAsync({ workspace, orgName: "South" })).rejects.toThrow("so AMC left it as it is.");
    expect(text(workspace, file)).toBe(first);
  }, LOADED_MS);

  test("amc mechanic init asks about every file first, and a setup fills in only what is missing", async () => {
    const workspace = folder(), file = join(".amc", "mechanic", "tuning.yaml"), targets = join(".amc", "mechanic", "targets.yaml");
    const tuning = loadMechanicTuning(workspace);
    saveMechanicTuning({ workspace, reason: "agreed in June", tuning: { mechanicTuning: { ...tuning.mechanicTuning, knobs: { ...tuning.mechanicTuning.knobs, diagnosticCadenceHours: 5 } } } });
    const own = pair(workspace, file), first = pair(workspace, targets), profiles = join(workspace, ".amc", "mechanic", "profiles.yaml"), before = readFileSync(profiles, "utf8");
    await expect(initMechanicWorkspaceAsync({ workspace })).rejects.toThrow("so AMC left it as it is.");
    expect(() => initMechanicWorkspace({ workspace })).toThrow("so AMC left it as it is.");
    expect([pair(workspace, file), pair(workspace, targets)]).toEqual([own, first]);
    rmSync(join(workspace, targets)); rmSync(join(workspace, `${targets}.sig`));
    expect(initMissingMechanicFiles(workspace)).toEqual(["targets.yaml"]);
    expect([pair(workspace, file), existsSync(join(workspace, targets))]).toEqual([own, true]);
    rmSync(join(workspace, file)); rmSync(join(workspace, `${file}.sig`));
    writeFileSync(profiles, `${before}# Ana\n`);
    await expect(initMechanicWorkspaceAsync({ workspace })).rejects.toThrow("so AMC left it as it is.");
    expect(readFileSync(profiles, "utf8")).toBe(`${before}# Ana\n`);
  }, LOADED_MS);

  test("a file that AMC cannot open is named and stays", () => {
    const workspace = folder(), file = join(".amc", "bench", "policy.yaml");
    rmSync(join(workspace, file));
    renameSync(join(workspace, ".amc", "bench"), join(workspace, "bench"));
    writeFileSync(join(workspace, ".amc", "bench"), "not a folder");
    expect(() => initBenchPolicy(workspace)).toThrow(`AMC cannot read ${file}: it cannot be opened. AMC left the file as it is.`);
  }, LOADED_MS);
});

test("every text that this version starts with stands in the list of starting texts", async () => {
  const workspace = folder(), missing: string[] = [];
  const check = (file: string): void => {
    const known = STARTING_TEXTS[`.amc/${file}`], hash = sha256Hex(readFileSync(join(workspace, ".amc", file)));
    if (!known?.includes(hash)) missing.push(`src/utils/startingTexts.ts, ".amc/${file}": add "${hash}"`);
  };
  // These hold an id, a time or a choice of the workspace, so their commands build the text to compare with.
  const built = new Set(["federation/federation.yaml", "value/contracts/agents/default.yaml", "mechanic/targets.yaml", "mechanic/tuning.yaml"]);
  for (const [, files, terminal] of COMMANDS) { await terminal(workspace); for (const file of files) if (!built.has(file)) check(file); }
  initActionPolicy(workspace, withWorkingYes(defaultActionPolicy())); check("action-policy.yaml");
  initToolsConfig(workspace, startingToolsConfig()); check("tools.yaml");
  expect(missing).toEqual([]);
}, LOADED_MS);

test("the starting routes answer 409 with the same words, and leave the file as it is", async () => {
  const workspace = folder();
  const routes = [[handleAdaptersRoute, "adapters/init", "adapters.yaml"], [handleAssuranceRoute, "assurance/init", "assurance/policy.yaml"], [handleComplianceRoute, "compliance/init", "compliance-maps.yaml"],
    [handleComplianceRoute, "policy/action/init", "action-policy.yaml"], [handleComplianceRoute, "policy/ops/init", "ops-policy.yaml"], [handleGatewayRoute, "gateway/init", "gateway.yaml"],
    [handleGovernorRoute, "governor/policy/init", "action-policy.yaml"], [handleToolsRoute, "tools/init", "tools.yaml"]] as const;
  for (const [handler, route, name] of routes) {
    const file = join(".amc", name), url = `/api/v1/${route}`;
    if (existsSync(join(workspace, file)) && text(workspace, file).startsWith("# Ana")) renameSync(join(workspace, file), join(workspace, "ana.yaml"));
    const started = await callRoute(handler, workspace, "POST", url, {});
    expect(started.json?.ok, `${url} ${started.body}`).toBe(true);
    writeFileSync(join(workspace, file), `# Ana looks after this\n${text(workspace, file)}`);
    const owned = pair(workspace, file);
    expect(await callRoute(handler, workspace, "POST", url, {}), url).toMatchObject({ status: 409, json: { ok: false, error: expect.stringContaining(`${file} is there already with settings of its own, so AMC left it as it is.`) } });
    expect(pair(workspace, file), url).toEqual(owned);
  }
}, LOADED_MS);

test("in the terminal the command ends with 1 and says how to go on", () => {
  const workspace = folder(), file = join(".amc", "action-policy.yaml"), home = process.env.AMC_HOME!;
  const amc = (...args: string[]) => {
    const run = spawnSync(process.execPath, ["--import", resolve("node_modules/tsx/dist/loader.mjs"), resolve("src/cli.ts"), ...args],
      { cwd: workspace, env: { ...process.env, NO_COLOR: "1", HOME: home, AMC_HOME: home }, encoding: "utf8", timeout: 120_000 });
    return { status: run.status, said: `${run.stdout}${run.stderr}` };
  };
  const policy = YAML.parse(text(workspace, file)) as Record<string, unknown>;
  writeFileSync(join(workspace, file), `# Ana looks after this\n${YAML.stringify(policy)}`);
  const own = text(workspace, file), refused = amc("policy", "action", "init");
  expect(refused.status).toBe(1);
  expect(refused.said).toContain(`${file} is there already with settings of its own, so AMC left it as it is. Change it there, then sign it with \`amc fix-signatures\`. To begin again with AMC's own text, move the file away first.`);
  expect(text(workspace, file)).toBe(own);
  expect(amc("fix-signatures").status).toBe(0);
  expect(amc("policy", "action", "verify").status).toBe(0);
  expect(text(workspace, file)).toBe(own);
}, LOADED_MS);
