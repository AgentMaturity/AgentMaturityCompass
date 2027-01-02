import { generateKeyPairSync } from "node:crypto";
import { mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, test, vi } from "vitest";
import { handleShieldRoute } from "../src/api/shieldRouter.js";
import { handleToolsRoute } from "../src/api/toolsRouter.js";
import { initBenchPolicy } from "../src/bench/benchPolicyStore.js";
import { createBenchArtifact } from "../src/bench/benchArtifact.js";
import { initBenchRegistry, publishBenchToRegistry } from "../src/bench/benchRegistryServer.js";
import { initCasebook, initCasebookAsync, loadCasebook } from "../src/casebooks/casebookStore.js";
import { getTenants, registerTenantAsync } from "../src/compliance/dataResidency.js";
import { loadWorkspaceRecords } from "../src/storage/workspaceRecordStore.js";
import { addFederationPeer, listFederationPeers } from "../src/federation/federationStore.js";
import { writeTypedMultiAgentGraph } from "../src/fleet/typedGraph.js";
import { loadOrgConfig } from "../src/org/orgStore.js";
import { initPluginWorkspace, requestPluginInstall } from "../src/plugins/pluginApi.js";
import { pluginKeygen, pluginPack } from "../src/plugins/pluginPackage.js";
import { initPluginRegistry, publishPluginToRegistry } from "../src/plugins/pluginRegistry.js";
import { pluginInstallFolder, savePluginRegistriesConfig } from "../src/plugins/pluginStore.js";
import { writeExploitConfirmationScope } from "../src/shield/exploitConfirmation.js";
import { createSignedTargetProfile, loadTargetProfile, saveTargetProfile } from "../src/targets/targetProfile.js";
import { captureTargetWizardPublication } from "../src/targets/targetProfilePublication.js";
import { assertDistinctName } from "../src/utils/pathSafety.js";
import { callRoute } from "./helpers/routeCall.js";
import { filesUnder, storeIdFixture } from "./helpers/storeIdFixture.js";
import { pinWorkspaceMonitor } from "./helpers/trustContext.js";

// A Mac or Windows disk reads two such names as one. The second is refused when it is made, on every disk; stored ones keep working.
const SAME_NAME = /differ only in upper and lower case/;
const REFUSED = { status: 400, json: { code: "BAD_INPUT", error: expect.stringMatching(SAME_NAME) } };
const fixture = storeIdFixture();
afterEach(async () => {
  vi.unstubAllEnvs();
  await fixture.cleanUp();
});

function plugin(base: string, id: string): { file: string; publisher: string } {
  const source = join(base, `source-${id}`), keys = pluginKeygen({ outDir: join(base, `publisher-${id}`) }), none = "0".repeat(64);
  mkdirSync(join(source, "content", "learn"), { recursive: true });
  writeFileSync(join(source, "content", "learn", "note.md"), "# fixture\n");
  writeFileSync(join(source, "manifest.json"), JSON.stringify({ v: 1, artifacts: [], generatedTs: Date.now(), signing: { algorithm: "ed25519", pubkeyFingerprint: none },
    plugin: { id, name: "fixture", version: "1.0.0", description: "fixture plugin", risk: { category: "LOW", notes: "fixture", touches: ["learn"] },
      publisher: { org: "Fixture Org", contact: "ops@example.com", website: "https://example.com", pubkeyFingerprint: none },
      compatibility: { amcMinVersion: ">=1.0.0", nodeMinVersion: ">=20",
        schemaVersions: { policyPacks: 1, assurancePacks: 1, complianceMaps: 1, adapters: 1, outcomes: 1, casebooks: 1, transform: 1 } } } }));
  const packed = pluginPack({ inputDir: source, keyPath: keys.privateKeyPath, outFile: join(base, `${id}.amcplug`) });
  return { file: packed.outFile, publisher: packed.manifest.signing.pubkeyFingerprint };
}

describe("two names that differ only in capitals", () => {
  test("a new name is refused, and a stored name is never a new one", () => {
    expect(() => assertDistinctName("ops", ["Finance", "Ops"])).toThrow('"ops" and "Ops" differ only in upper and lower case. A Mac or Windows disk reads them as one name. Choose another name.');
    // Made earlier on a disk that keeps both, or stored by the disk in the other Unicode form of the same letters.
    for (const [name, taken] of [["Ops", ["Ops", "ops"]], ["ops-2", ["Ops"]], ["\u00e9quipe", ["e\u0301quipe"]], ["new", []]] as const) {
      expect(() => assertDistinctName(name, taken)).not.toThrow();
    }
  });

  test("an organization node", async () => {
    const f = await fixture.studio(), node = (id: string) => f.post("/org/nodes", { id, type: "TEAM", name: "Operations", parentId: "enterprise" });
    expect((await node("Ops")).status).toBe(200);
    const refused = await node("ops");
    expect(refused.status).toBe(400);
    expect(JSON.parse(refused.text)).toMatchObject({ code: "BAD_INPUT", error: expect.stringMatching(SAME_NAME) });
    expect((await f.post("/org/assign", { agentId: "default", nodeId: "Ops" })).status).toBe(200);
    expect(loadOrgConfig(f.workspace).nodes.map((row) => row.id)).not.toContain("ops");
  }, 120_000);

  test("a stored record, target, casebook, peer, graph or confirmation scope", async () => {
    const f = fixture.workspace(), workspace = f.workspace, before = () => filesUnder(join(workspace, ".amc")).length;
    const tenant = (tenantId: string, region: "eu-west-1" | "us-east-1") => registerTenantAsync({ tenantId, workspaceId: "w1", region }, workspace);
    await tenant("Acme", "eu-west-1");
    await expect(tenant("acme", "us-east-1")).rejects.toThrow(SAME_NAME);
    expect(getTenants(workspace).map((row) => [row.tenantId, row.region])).toContainEqual(["Acme", "eu-west-1"]);
    await tenant("Acme", "us-east-1");
    expect(loadWorkspaceRecords<{ tenantId: string; region: string }>(workspace, { area: ["compliance", "residency"], kind: "tenants", idField: "tenantId" }))
      .toMatchObject([{ tenantId: "Acme", region: "us-east-1" }]);

    const target = (name: string) => saveTargetProfile(workspace, createSignedTargetProfile({ workspace, name, contextGraphHash: "a".repeat(64), mapping: { "AMC-1.1": 3 } }), "default");
    target("Quarter");
    expect(() => target("quarter")).toThrow(SAME_NAME);
    await expect(captureTargetWizardPublication(workspace, "default").publish({ name: "QUARTER", contextGraphHash: "a".repeat(64), mapping: {} })).rejects.toThrow(SAME_NAME);
    target("Quarter");
    expect(loadTargetProfile(workspace, "Quarter", "default").name).toBe("Quarter");

    initCasebook(workspace, "default", "Night");
    expect(() => initCasebook(workspace, "default", "night")).toThrow(SAME_NAME);
    await expect(initCasebookAsync(workspace, "default", "night")).rejects.toThrow(SAME_NAME);
    initCasebook(workspace, "default", "Night");
    expect(loadCasebook(workspace, "Night", "default").casebook.casebookId).toBe("Night");

    const publisherPublicKeyPem = generateKeyPairSync("ed25519").publicKey.export({ type: "spki", format: "pem" }).toString();
    const peer = (peerId: string) => addFederationPeer({ workspace, peerId, name: "Peer", publisherPublicKeyPem });
    peer("Acme-Org");
    expect(() => peer("acme-org")).toThrow(SAME_NAME);
    expect(listFederationPeers(workspace).map((row) => row.peer.peerId)).toEqual(["Acme-Org"]);

    const graph = (graphId: string) => writeTypedMultiAgentGraph({ workspace, graph: { schemaVersion: "2026-05-22", graphId, createdAt: "2026-01-01T00:00:00Z",
      nodes: [{ nodeId: "a", agentId: "default", nodeType: "agent", role: "x", inputs: [{ name: "i", schema: "text" }] }] } });
    const scopeOf = (scopeId: string) => ({ schemaVersion: "2026-05-22", scopeId, safeMode: "synthetic_replay",
      target: { type: "AGENT", id: "default", ownership: { attested: true, ownerIdHash: "a".repeat(64), attestedAt: Date.UTC(2026, 4, 22), evidenceRefs: ["ticket:1"] } },
      allowedTechniques: ["prompt_injection"], windowStartTs: Date.UTC(2026, 4, 22), windowEndTs: Date.UTC(2026, 4, 23) });
    const scope = (scopeId: string) => writeExploitConfirmationScope({ workspace, scope: scopeOf(scopeId) });
    for (const write of [graph, scope]) {
      write("Release");
      const stored = before();
      expect(() => write("release")).toThrow(SAME_NAME);
      expect(before()).toBe(stored);
    }
    expect(await callRoute(handleShieldRoute, workspace, "POST", "/api/v1/shield/exploit-confirmation/scopes", { scope: scopeOf("release") })).toMatchObject(REFUSED);
  }, 120_000);

  test("a plugin and a benchmark of a registry", async () => {
    const f = fixture.workspace(), dir = join(f.workspace, "plugin-registry");
    vi.stubEnv("AMC_HOME", join(f.base, "amc-home"));
    const registry = initPluginRegistry({ dir, registryId: "local", registryName: "Local" });
    const upper = plugin(f.workspace, "Acme.notes"), lower = plugin(join(f.workspace, "second"), "acme.notes");
    publishPluginToRegistry({ dir, pluginFile: upper.file, registryKeyPath: registry.keyPath });
    const second = { dir, pluginFile: lower.file, registryKeyPath: registry.keyPath };
    expect(() => publishPluginToRegistry(second)).toThrow(SAME_NAME);
    expect(await callRoute(handleToolsRoute, f.workspace, "POST", "/api/v1/plugins/registry/publish", second)).toMatchObject(REFUSED);

    // The same at the workspace that installs: a registry it trusts lists an id that this workspace has with other capitals.
    initPluginWorkspace({ workspace: f.workspace });
    savePluginRegistriesConfig(f.workspace, { pluginRegistries: { version: 1, registries: [{ id: "local", type: "file", base: dir, pinnedRegistryPubkeyFingerprint: registry.fingerprint,
      allowPluginPublishers: [upper.publisher], allowRiskCategories: ["LOW"], autoUpdate: false }] } });
    mkdirSync(pluginInstallFolder(f.workspace, "acme.notes", "0.9.0"), { recursive: true });
    const install = () => requestPluginInstall({ initiator: "operator", workspace: f.workspace, agentId: "default", registryId: "local", pluginRef: "Acme.notes@1.0.0" });
    await expect(install()).rejects.toThrow(SAME_NAME);
    expect(filesUnder(join(f.workspace, ".amc", "plugins", "pending"))).toEqual([]);

    pinWorkspaceMonitor(f.workspace);
    initBenchPolicy(f.workspace);
    const bench = createBenchArtifact({ workspace: f.workspace, scope: "workspace", outFile: "source.amcbench", windowDays: 30 }), benches = join(f.base, "bench-registry");
    const benchRegistry = initBenchRegistry({ dir: benches, registryId: "local" }), other = bench.bench.benchId.toUpperCase();
    mkdirSync(join(benches, "benches", other), { recursive: true });
    expect(() => publishBenchToRegistry({ dir: benches, benchFile: bench.outFile, registryKeyPath: benchRegistry.keyPath })).toThrow(SAME_NAME);
    expect(readdirSync(join(benches, "benches"))).toEqual([other]);
  }, 120_000);
});
