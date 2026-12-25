import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { initAssurancePolicy, loadAssurancePolicy, saveAssurancePolicy } from "../src/assurance/assurancePolicyStore.js";
import { runAssurance } from "../src/assurance/assuranceRunner.js";
import { initBenchPolicy, loadBenchPolicy, saveBenchPolicy } from "../src/bench/benchPolicyStore.js";
import { initBenchRegistry } from "../src/bench/benchRegistryServer.js";
import { initCasebook } from "../src/casebooks/casebookStore.js";
import { getPrivateKeyPem, signHexDigest } from "../src/crypto/keys.js";
import { runDiagnostic } from "../src/diagnostic/runner.js";
import { federateInitCli } from "../src/federation/federationCli.js";
import { ensureFederationPublisherKey } from "../src/federation/federationIdentity.js";
import { openLedger } from "../src/ledger/ledger.js";
import { notaryInitCli } from "../src/notary/notaryCli.js";
import { notaryPublicKeyPath } from "../src/notary/notaryConfigStore.js";
import { sha256Hex } from "../src/utils/hash.js";
import { startFakeAgentServer, useFakeAgentEnv } from "./helpers/fakeAgentServer.js";
import { enc, storeIdFixture, type StudioFixture } from "./helpers/storeIdFixture.js";
import { operatorTrustHome, pinWorkspaceMonitor, workspaceKeyPem, type TestPin } from "./helpers/trustContext.js";

// An answer names AMC's own files from the workspace folder, as `.amc/...`. A route that takes a file finds such a name
// there, also when the process was started in another folder, as with a host and in the app.
const fixture = storeIdFixture(), startedIn = process.cwd(), homes: string[] = [];
let f: StudioFixture;

beforeAll(async () => {
  f = await fixture.studio();
  pinWorkspaceMonitor(f.workspace);
  process.chdir(f.scratch);
}, 60_000);
afterAll(async () => {
  process.chdir(startedIn);
  vi.unstubAllEnvs();
  await fixture.cleanUp();
  for (const home of homes) rmSync(home, { recursive: true, force: true });
});

/** The operator trusts the keys of this workspace, and the ones that a test adds. */
function trust(...more: TestPin[]): void {
  const home = operatorTrustHome([
    { publicKeyPem: workspaceKeyPem(f.workspace, "auditor"), purposes: ["artifact-seal", "revocation-list", "config-signature"] },
    { publicKeyPem: workspaceKeyPem(f.workspace, "monitor"), purposes: ["ledger-row"] }, ...more]);
  homes.push(home);
  vi.stubEnv("AMC_HOME", home);
}

const read = <T>(text: string): T => {
  const answer = JSON.parse(text) as { data?: T };
  return answer.data ?? (answer as T);
};
async function post<T = Record<string, unknown>>(path: string, body: unknown, status = 200): Promise<T> {
  const answer = await f.post(path, body);
  expect(answer.status, `${path} ${answer.text}`).toBe(status);
  return read<T>(answer.text);
}
async function get<T>(path: string): Promise<T> {
  const answer = await f.get(path, "OWNER");
  expect(answer.status, `${path} ${answer.text}`).toBe(200);
  return read<T>(answer.text);
}

describe("a file that an answer names goes back to the route that takes a file", () => {
  // First, because a federation package carries every bench that the workspace holds.
  test("a federation package, and the files of an experiment", async () => {
    federateInitCli({ workspace: f.workspace, orgName: "Fixture" });
    trust({ publicKeyPem: ensureFederationPublisherKey(f.workspace).publicKeyPem, purposes: ["artifact-seal"] });
    const { outFile } = await post<{ outFile: string }>("/federation/export", {});
    expect(outFile).toBe(".amc/federation/outbox/latest.amcfed");
    await post("/federation/import", { path: outFile });

    initCasebook(f.workspace, "default", "wording");
    writeFileSync(join(f.workspace, "candidate.yaml"), "candidate: 1\n");
    const digestSha256 = sha256Hex("candidate: 1\n"), signature = signHexDigest(digestSha256, getPrivateKeyPem(f.workspace, "auditor"));
    writeFileSync(join(f.workspace, "candidate.yaml.sig"), JSON.stringify({ digestSha256, signature, signedTs: Date.now(), signer: "auditor" }));
    const ledger = openLedger(f.workspace);
    ledger.startSession({ sessionId: "seed", runtime: "unknown", binaryPath: "vitest", binarySha256: "vitest" });
    for (const ts of [Date.now() - 20 * 86_400_000, Date.now()]) {
      ledger.appendEvidence({ sessionId: "seed", runtime: "unknown", eventType: "audit", payload: "{}", payloadExt: "json", inline: true, ts,
        meta: { agentId: "default", trustTier: "OBSERVED", auditType: "EXECUTE_WITHOUT_TICKET_ATTEMPTED" } });
    }
    ledger.sealSession("seed");
    ledger.close();
    const { experimentId } = await post<{ experimentId: string }>("/experiments/create", { name: "wording", casebookId: "wording" });
    await post(`/experiments/${experimentId}/baseline`, {});
    await post(`/experiments/${experimentId}/candidate`, { candidateFile: "candidate.yaml" });
    await post(`/experiments/${experimentId}/run`, { mode: "sandbox", candidateWindow: "14d" });
    const policyPath = ".amc/agents/default/experimentGate.json";
    mkdirSync(join(f.workspace, ".amc", "agents", "default"), { recursive: true });
    writeFileSync(join(f.workspace, policyPath), JSON.stringify({ minUpliftSuccessRate: 0, minUpliftValuePoints: 0 }));
    expect((await post<{ reasons: string[] }>(`/experiments/${experimentId}/gate`, { policyPath })).reasons.join(" ")).not.toContain("no longer admitted");
  }, 120_000);

  test("a passport", async () => {
    trust();
    const outFile = ".amc/passport/exports/agent/default/latest.amcpass";
    await post("/passport/create", { scopeType: "AGENT", scopeId: "default", outFile });
    const { exports } = await get<{ exports: Array<{ file: string }> }>("/passport/exports");
    expect(exports.map((row) => row.file)).toEqual([outFile]);
    expect(await post("/passport/verify", { file: exports[0]!.file })).toMatchObject({ ok: true, errors: [] });
  }, 120_000);

  test("an audit binder, and nothing outside the folder of the binder exports", async () => {
    trust();
    const outFile = ".amc/audit/binders/exports/workspace/workspace/one.amcaudit";
    await post("/audit/binder/export", { scopeType: "WORKSPACE", outFile });
    const { exports } = await get<{ exports: Array<{ file: string; binderId: string }> }>("/audit/binders"), listed = exports[0]!;
    expect(listed.file).toBe(outFile);
    const check = (file: string) => f.get(`/audit/binders/${enc(listed.binderId)}/verify?file=${enc(file)}`);
    for (const file of [listed.file, join(f.workspace, outFile), "workspace/workspace/one.amcaudit"]) {
      const checked = await check(file);
      expect([checked.status, (JSON.parse(checked.text) as { ok: boolean }).ok], `${file} ${checked.text}`).toEqual([200, true]);
    }
    for (const file of ["../../../keys/auditor_ed25519.pub", ".amc/audit/binders/exports", ".", "../x.amcaudit", join(f.scratch, "x")]) {
      const refused = await check(file);
      expect([refused.status, JSON.parse(refused.text)], file).toEqual([400, { error: "file must be inside the audit binder exports directory" }]);
    }
    const other = await check(".amc/keys/auditor_ed25519.pub"); // read as a name from the exports folder, where no such file is
    expect([other.status, (JSON.parse(other.text) as { errors: Array<{ code: string }> }).errors.map((row) => row.code)]).toEqual([422, ["UNREADABLE"]]);
  }, 120_000);

  test("a bench", async () => {
    trust();
    initBenchPolicy(f.workspace);
    const policy = loadBenchPolicy(f.workspace), gates = { minIntegrityIndexForPublish: 0, minCorrelationRatioForPublish: 0, requireTrustLevelForPublish: "LOW" as const };
    saveBenchPolicy(f.workspace, { ...policy, benchPolicy: { ...policy.benchPolicy, integrityGates: { ...policy.benchPolicy.integrityGates, ...gates } } });
    const { outFile } = await post<{ outFile: string }>("/bench/create", { scope: "workspace" });
    expect(outFile).toMatch(/^\.amc\/bench\/exports\//);
    expect((await get<{ exports: Array<{ file: string }> }>("/bench/exports")).exports.map((row) => row.file)).toContain(outFile);
    const registry = initBenchRegistry({ dir: join(f.workspace, "bench-registry"), registryId: "fixture" });
    writeFileSync(join(f.workspace, "bench.key"), readFileSync(registry.keyPath), { mode: 0o600 });
    const asked = await post<{ approvalRequestId: string }>("/bench/publish", { file: outFile, registryDir: "bench-registry", registryKeyPath: "bench.key", explicitOwnerAck: true });
    expect(asked.approvalRequestId).toMatch(/^apprreq_/);
    for (const odd of [{ file: 7 }, { registryDir: 7 }, { registryKeyPath: 7 }]) {
      const refused = await f.post("/bench/publish", { file: "no-such.amcbench", registryDir: "bench-registry", registryKeyPath: "bench.key", explicitOwnerAck: true, ...odd });
      expect([refused.status, JSON.parse(refused.text)], JSON.stringify(odd)).toEqual([400, { error: "file, registryDir and registryKeyPath required" }]);
    }
  }, 120_000);

  test("a benchmark", async () => {
    trust();
    const run = await runDiagnostic({ workspace: f.workspace, agentId: "default", window: "14d", targetName: "default", claimMode: "auto" });
    const { outFile } = await post<{ outFile: string }>("/api/v1/benchmarks/export", { runId: run.runId, outFile: ".amc/exports/run.amcbench" });
    expect(outFile).toBe(".amc/exports/run.amcbench");
    expect(await post("/api/v1/benchmarks/verify", { file: outFile })).toMatchObject({ ok: true, errors: [] });
  }, 120_000);

  test("an assurance certificate", async () => {
    trust();
    const agent = await startFakeAgentServer(), restoreEnv = useFakeAgentEnv(agent.baseUrl);
    try {
      const run = await runAssurance({ workspace: f.workspace, agentId: "default", mode: "supervise", window: "14d", packId: "chainEscalation" });
      initAssurancePolicy(f.workspace);
      const { assurancePolicy } = loadAssurancePolicy(f.workspace), gates = { ...assurancePolicy.gates, minIntegrityIndex: 0, minCorrelationRatio: 0, minObservedShare: 0 };
      saveAssurancePolicy(f.workspace, { assurancePolicy: { ...assurancePolicy, gates } });
      const { outFile } = await post<{ outFile: string }>("/api/v1/assurance/cert", { runId: run.assuranceRunId });
      expect(outFile).toMatch(/^\.amc\/assurance\//);
      expect(await post("/api/v1/assurance/cert/verify", { file: outFile })).toMatchObject({ ok: true, errors: [] });
    } finally {
      restoreEnv();
      await agent.close();
    }
  }, 120_000);

  test("a plugin package and its registry", async () => {
    const source = join(f.workspace, "my-plugin");
    mkdirSync(join(source, "content", "learn"), { recursive: true });
    writeFileSync(join(source, "content", "learn", "note.md"), "# note\n");
    writeFileSync(join(source, "manifest.json"), JSON.stringify({ v: 1, artifacts: [], generatedTs: Date.now(), signing: { algorithm: "ed25519", pubkeyFingerprint: "0".repeat(64) },
      plugin: { id: "amc.plugin.fixture.files", name: "fixture", version: "1.0.0", description: "fixture plugin", risk: { category: "LOW", notes: "fixture", touches: ["learn"] },
        publisher: { org: "Fixture", contact: "ops@example.com", website: "https://example.com", pubkeyFingerprint: "0".repeat(64) },
        compatibility: { amcMinVersion: ">=1.0.0", nodeMinVersion: ">=20",
          schemaVersions: { policyPacks: 1, assurancePacks: 1, complianceMaps: 1, adapters: 1, outcomes: 1, casebooks: 1, transform: 1 } } } }));
    trust();
    const key = await post<{ privateKeyPath: string; publicKeyPath: string }>("/api/v1/plugins/keygen", { outDir: ".amc/exports/publisher" }, 201);
    expect(key).toMatchObject({ privateKeyPath: ".amc/exports/publisher/publisher.key", publicKeyPath: ".amc/exports/publisher/publisher.pub" });
    const { outFile } = await post<{ outFile: string }>("/api/v1/plugins/pack", { inputDir: "my-plugin", keyPath: key.privateKeyPath, outFile: ".amc/exports/one.amcplug" }, 201);
    expect(outFile).toBe(".amc/exports/one.amcplug");
    const registry = await post<{ dir: string; pubPath: string; keyPath: string; fingerprint: string }>("/api/v1/plugins/registry/init", { dir: ".amc/exports/registry", registryId: "fixture" }, 201);
    expect([registry.dir, registry.pubPath]).toEqual([".amc/exports/registry", ".amc/exports/registry/registry.pub"]);
    trust({ publicKeyPem: readFileSync(join(f.workspace, key.publicKeyPath), "utf8"), purposes: ["artifact-seal"] },
      { publicKeyPem: readFileSync(join(f.workspace, registry.pubPath), "utf8"), purposes: ["artifact-seal"] });
    // Every call of trust() makes a new operator home. The registry's key lies in the one before it.
    const registryKeyPath = join(homes.at(-1)!, "registry-keys", basename(registry.keyPath));
    mkdirSync(dirname(registryKeyPath));
    copyFileSync(registry.keyPath, registryKeyPath);
    expect(await post("/api/v1/plugins/verify", { file: outFile })).toMatchObject({ ok: true, errors: [] });
    expect(await post("/api/v1/plugins/print", { file: outFile })).toMatchObject({ file: outFile, pluginId: "amc.plugin.fixture.files" });
    await post("/api/v1/plugins/registry/publish", { dir: registry.dir, pluginFile: outFile, registryKeyPath }, 201);
    expect(await post("/api/v1/plugins/registry/verify", { dir: registry.dir })).toMatchObject({ ok: true, errors: [] });
    expect(await post("/api/v1/plugins/registry-fingerprint", { pubkeyPath: registry.pubPath })).toEqual({ fingerprint: registry.fingerprint });
    expect(JSON.stringify(await post("/api/v1/plugins/search", { registry: registry.dir }))).toContain("amc.plugin.fixture.files");
  }, 120_000);

  test("a notary attestation and a signed file, at both routes", async () => {
    const notaryDir = join(f.base, "notary");
    vi.stubEnv("AMC_NOTARY_DIR", notaryDir);
    vi.stubEnv("AMC_NOTARY_PASSPHRASE", "request-files-passphrase");
    await notaryInitCli({ notaryDir });
    trust({ publicKeyPem: readFileSync(notaryPublicKeyPath(notaryDir), "utf8"), purposes: ["notary"] });
    for (const [make, check, status] of [["/api/v1/crypto/notary/attest", "/api/v1/crypto/notary/verify-attest", 201], ["/api/v1/attest/notary", "/api/v1/attest/notary/verify", 200]] as const) {
      const { outFile } = await post<{ outFile: string }>(make, { outFile: ".amc/exports/notary.amcattest" }, status);
      expect(outFile).toBe(".amc/exports/notary.amcattest");
      expect(await post(check, { file: outFile })).toMatchObject({ ok: true, errors: [] });
      rmSync(join(f.workspace, outFile));
    }
    writeFileSync(join(f.workspace, "letter.txt"), "a letter");
    await post("/api/v1/crypto/notary/sign", { kind: "BUNDLE", inFile: "letter.txt", outFile: "letter.sig" }, 201);
    expect(existsSync(join(f.workspace, "letter.sig"))).toBe(true);
  }, 120_000);

  test("a folder of a person's own notes", async () => {
    mkdirSync(join(f.workspace, "notes"));
    writeFileSync(join(f.workspace, "notes", "one.txt"), "a note\n");
    expect(await post("/api/v1/evidence/collect", { inputPath: "notes", type: "generic_text" }, 201)).toMatchObject({ collected: true, fileCount: 1 });
  }, 120_000);
});
