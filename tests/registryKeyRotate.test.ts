/**
 * T-093 D4: `registry rotate-key` replaces a registry's signing key and re-signs the index without adding a field to it,
 * and a verifier pinned to the new key refuses an index the old key signed.
 */
import { generateKeyPairSync, sign } from "node:crypto";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { Command } from "commander";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { handleToolsRoute } from "../src/api/toolsRouter.js";
import { ControlFileLockError, withControlFileLock } from "../src/lifecycle/controlFileLock.js";
import { initWorkspace } from "../src/workspace.js";
import { pluginKeygen, pluginPack } from "../src/plugins/pluginPackage.js";
import { initPluginRegistry, publishPluginToRegistry, rotatePluginRegistryKey, verifyPluginRegistry } from "../src/plugins/pluginRegistry.js";
import { browseRegistry, registryTrust, resolveRegistryPackage } from "../src/plugins/pluginRegistryClient.js";
import { initBenchRegistry, publishBenchToRegistry, rotateBenchRegistryKey, verifyBenchRegistry } from "../src/bench/benchRegistryServer.js";
import { createBenchArtifact } from "../src/bench/benchArtifact.js";
import { initBenchPolicy } from "../src/bench/benchPolicyStore.js";
import { registerRegistryRotateKey } from "../src/registry/registryKeyCommands.js";
import { canonicalize } from "../src/utils/json.js";
import { sha256Hex } from "../src/utils/hash.js";
import { callRoute } from "./helpers/routeCall.js";
import { pinnedTrust, pinWorkspaceMonitor } from "./helpers/trustContext.js";

// A command that waits for another one gives up after 100 ms here instead of 5 s.
vi.mock("../src/lifecycle/controlFileLock.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/lifecycle/controlFileLock.js")>();
  return { ...actual, withControlFileLock: ((input) => actual.withControlFileLock({ ...input, timeoutMs: 100 })) as typeof actual.withControlFileLock };
});

const roots: string[] = [];
let amcHome = "";

function root(): string {
  const dir = mkdtempSync(join(tmpdir(), "amc-registry-rotate-"));
  roots.push(dir);
  return dir;
}

beforeEach(() => {
  amcHome = join(root(), "amc-home");
  process.env.AMC_HOME = amcHome;
});

afterEach(() => {
  vi.restoreAllMocks();
  while (roots.length > 0) rmSync(roots.pop()!, { recursive: true, force: true });
});

const seal = (publicKeyPem: string) => pinnedTrust([{ publicKeyPem, purposes: ["artifact-seal"] }]);
type Verdict = { ok: boolean; errors: string[]; report: { issuerAdmission: { signatures: { status: string; detail: string | null }[] } } };
/** Everything a verifier says about a refusal: integrity errors and each signature's admission status and detail. */
const verdictText = (r: Verdict) => [...r.errors, ...r.report.issuerAdmission.signatures.map((s) => `${s.status} ${s.detail ?? ""}`)].join("\n");
/** A verifier that admits only the old key refuses the rotated index with the ordinary verdict and no retired-key claim. */
function expectOrdinaryRefusal(r: Verdict): void {
  expect(r.ok).toBe(false);
  expect(verdictText(r)).toMatch(/not-pinned|index signature (verification failed|invalid)|does not match/);
  expect(verdictText(r)).not.toMatch(/retired/i);
}
const registryKeys = (dir: string) => Object.keys(JSON.parse(readFileSync(join(dir, "index.json"), "utf8")).registry).sort();

function pluginPackage(base: string, version: string): string {
  const source = join(base, `plugin-${version}`);
  mkdirSync(join(source, "content", "learn"), { recursive: true });
  writeFileSync(join(source, "content", "learn", "note.md"), "# fixture\n");
  writeFileSync(join(source, "manifest.json"), JSON.stringify({
    v: 1,
    plugin: {
      id: "amc.plugin.fixture.rotate", name: "fixture", version, description: "fixture plugin",
      publisher: { org: "Fixture Org", contact: "ops@example.com", website: "https://example.com", pubkeyFingerprint: "0".repeat(64) },
      compatibility: { amcMinVersion: ">=1.0.0", nodeMinVersion: ">=20",
        schemaVersions: { policyPacks: 1, assurancePacks: 1, complianceMaps: 1, adapters: 1, outcomes: 1, casebooks: 1, transform: 1 } },
      risk: { category: "LOW", notes: "fixture", touches: ["learn"] }
    },
    artifacts: [], generatedTs: Date.now(), signing: { algorithm: "ed25519", pubkeyFingerprint: "0".repeat(64) }
  }));
  const keys = pluginKeygen({ outDir: join(base, `publisher-${version}`) });
  return pluginPack({ inputDir: source, keyPath: keys.privateKeyPath, outFile: join(base, `plugin-${version}.amcplug`) }).outFile;
}

function snapshot(dir: string): Record<string, string> {
  return Object.fromEntries(["index.json", "index.sig", "registry.pub"].map((name) => [name, readFileSync(join(dir, name), "utf8")]));
}

/** An index signed with the old key and the old registry.pub put back: what a holder of the retired key can publish. */
function forgeWithOldKey(dir: string, forged: string, oldPub: string, oldKey: string, oldFingerprint: string): void {
  cpSync(dir, forged, { recursive: true });
  const index = JSON.parse(readFileSync(join(forged, "index.json"), "utf8")) as { registry: Record<string, unknown> };
  const body = { ...index, registry: { ...index.registry, issuerFingerprint: oldFingerprint, name: "forged" } };
  const payload = Buffer.from(canonicalize(body), "utf8");
  writeFileSync(join(forged, "index.json"), `${canonicalize(body)}\n`);
  writeFileSync(join(forged, "index.sig"), JSON.stringify({ digestSha256: sha256Hex(payload), signature: sign(null, payload, oldKey).toString("base64"),
    signedTs: Date.now(), signer: "registry" }));
  writeFileSync(join(forged, "registry.pub"), oldPub);
}

describe("plugin registry rotate-key", () => {
  test("rotates without a new index field and refuses content signed with the old key", async () => {
    const base = root(), dir = join(base, "registry");
    const init = initPluginRegistry({ dir, registryId: "fixture" });
    const oldPub = readFileSync(init.pubPath, "utf8"), oldKey = readFileSync(init.keyPath, "utf8");
    publishPluginToRegistry({ dir, pluginFile: pluginPackage(base, "1.0.0"), registryKeyPath: init.keyPath });
    const keysBefore = registryKeys(dir);

    const out = rotatePluginRegistryKey({ dir, registryKeyPath: init.keyPath });
    const newPub = readFileSync(join(dir, "registry.pub"), "utf8");
    expect(out.fingerprint).not.toBe(init.fingerprint);
    expect(out.retiredFingerprint).toBe(init.fingerprint);
    expect(out.keyPath).toBe(join(amcHome, "registry-keys", `plugin-registry-${out.fingerprint}.key`));
    expect(statSync(out.keyPath).mode & 0o777).toBe(0o600);
    const index = JSON.parse(readFileSync(join(dir, "index.json"), "utf8"));
    expect(index.registry.issuerFingerprint).toBe(out.fingerprint);
    // No new field: a build with the earlier index schema rebuilds the same signed bytes and needs only the new pin.
    expect(registryKeys(dir)).toEqual(keysBefore);
    expect(index.plugins).toHaveLength(1);

    expect(verifyPluginRegistry(dir, seal(newPub)).ok).toBe(true);
    // A stale pin of the old key beside the new one does not refuse an index the new key signed.
    expect(verifyPluginRegistry(dir, pinnedTrust([oldPub, newPub].map((publicKeyPem) => ({ publicKeyPem, purposes: ["artifact-seal"] })))).errors).toEqual([]);
    const pinnedOld = verifyPluginRegistry(dir, seal(oldPub));
    expectOrdinaryRefusal(pinnedOld);
    expect(pinnedOld.report.issuerAdmission.signatures.map((s) => s.status)).toEqual(["not-pinned"]);
    const oldPubPath = join(base, "old.pub");
    writeFileSync(oldPubPath, oldPub);
    expectOrdinaryRefusal(verifyPluginRegistry(dir, seal(oldPub), oldPubPath));

    const forged = join(base, "forged");
    forgeWithOldKey(dir, forged, oldPub, oldKey, init.fingerprint);
    expect(verifyPluginRegistry(forged, seal(oldPub)).ok).toBe(true); // the forgery is well formed under the old key
    expectOrdinaryRefusal(verifyPluginRegistry(forged, seal(newPub)));
    await expect(browseRegistry({ registryBase: forged, trust: registryTrust(out.fingerprint) })).rejects.toThrow(/not admitted/);

    const before = snapshot(dir);
    expect(() => publishPluginToRegistry({ dir, pluginFile: pluginPackage(base, "1.0.1"), registryKeyPath: init.keyPath }))
      .toThrow(/does not match this registry's registry.pub/);
    expect(snapshot(dir)).toEqual(before);
    publishPluginToRegistry({ dir, pluginFile: pluginPackage(base, "1.0.2"), registryKeyPath: out.keyPath });
    expect(verifyPluginRegistry(dir, seal(newPub)).ok).toBe(true);
  });

  test("refuses a key that does not match registry.pub and changes nothing", () => {
    const base = root(), dir = join(base, "registry");
    initPluginRegistry({ dir, registryId: "fixture" });
    const other = join(base, "other.key");
    writeFileSync(other, generateKeyPairSync("ed25519").privateKey.export({ format: "pem", type: "pkcs8" }).toString(), { mode: 0o600 });
    const before = snapshot(dir), keysBefore = readdirSync(join(amcHome, "registry-keys"));
    expect(() => rotatePluginRegistryKey({ dir, registryKeyPath: other })).toThrow(/does not match this registry's registry.pub/);
    expect(snapshot(dir)).toEqual(before);
    expect(readdirSync(join(amcHome, "registry-keys"))).toEqual(keysBefore);
  });

  test("publish and rotate-key refuse a list that was edited after it was signed", async () => {
    const base = root(), dir = join(base, "registry");
    const init = initPluginRegistry({ dir, registryId: "fixture" });
    const file = join(dir, "index.json"), index = JSON.parse(readFileSync(file, "utf8")) as { registry: Record<string, unknown> };
    writeFileSync(file, JSON.stringify({ ...index, registry: { ...index.registry, name: "edited" } }));
    const before = snapshot(dir), keysBefore = readdirSync(join(amcHome, "registry-keys"));
    const publish = { dir, pluginFile: pluginPackage(base, "1.0.0"), registryKeyPath: init.keyPath };
    expect(() => publishPluginToRegistry(publish)).toThrow(/does not verify under registry.pub/);
    expect(await callRoute(handleToolsRoute, base, "POST", "/api/v1/plugins/registry/publish", publish))
      .toMatchObject({ status: 409, json: { error: expect.stringMatching(/does not verify under registry.pub\. Nothing was changed\. If a key change was interrupted/) } });
    expect(() => rotatePluginRegistryKey({ dir, registryKeyPath: init.keyPath })).toThrow(/does not verify under registry.pub/);
    expect(snapshot(dir)).toEqual(before);
    expect(readdirSync(join(dir, "packages"))).toEqual([]);
    expect(readdirSync(join(amcHome, "registry-keys"))).toEqual(keysBefore);
  });

  test("init, publish and rotate-key each wait while another one works on the registry", () => {
    const base = root(), dir = join(base, "registry");
    const init = initPluginRegistry({ dir, registryId: "fixture" });
    const before = snapshot(dir), keysBefore = readdirSync(join(amcHome, "registry-keys"));
    withControlFileLock({ root: dir, name: "plugin-registry-publication", operation: () => {
      expect(() => initPluginRegistry({ dir })).toThrow(ControlFileLockError);
      expect(() => publishPluginToRegistry({ dir, pluginFile: join(base, "none.amcplug"), registryKeyPath: init.keyPath })).toThrow(ControlFileLockError);
      expect(() => rotatePluginRegistryKey({ dir, registryKeyPath: init.keyPath })).toThrow(ControlFileLockError);
    } });
    expect(snapshot(dir)).toEqual(before);
    expect(readdirSync(join(amcHome, "registry-keys"))).toEqual(keysBefore);
    expect(rotatePluginRegistryKey({ dir, registryKeyPath: init.keyPath }).retiredFingerprint).toBe(init.fingerprint);
  });

  test("an entry of the list names a file inside the registry folder", async () => {
    const base = root(), dir = join(base, "registry");
    const init = initPluginRegistry({ dir, registryId: "fixture" });
    publishPluginToRegistry({ dir, pluginFile: pluginPackage(base, "1.0.0"), registryKeyPath: init.keyPath });
    const file = join(dir, "index.json"), pub = readFileSync(init.pubPath, "utf8");
    const listed = JSON.parse(readFileSync(file, "utf8")) as { plugins: { id: string; versions: Record<string, unknown>[] }[] };
    const beside = relative(dir, join(base, "plugin-1.0.0.amcplug"));
    for (const url of [relative(dir, base), beside, beside.replaceAll(".", "%2e")]) {
      const payload = Buffer.from(canonicalize({ ...listed, plugins: [{ ...listed.plugins[0]!, versions: [{ ...listed.plugins[0]!.versions[0]!, url }] }] }), "utf8");
      writeFileSync(file, payload);
      writeFileSync(join(dir, "index.sig"), JSON.stringify({ digestSha256: sha256Hex(payload),
        signature: sign(null, payload, readFileSync(init.keyPath, "utf8")).toString("base64"), signedTs: Date.now(), signer: "registry" }));
      expect(verifyPluginRegistry(dir, seal(pub)).errors).toEqual([`registry entry url escapes registry root: ${url}`]);
      await expect(resolveRegistryPackage({ registryBase: dir, pluginRef: listed.plugins[0]!.id, pinnedRegistryPubkeyFingerprint: init.fingerprint }))
        .rejects.toThrow(/escapes registry root/);
    }
  });

  test("the rotate-key command prints the new fingerprint and the re-pin instruction", async () => {
    const base = root(), dir = join(base, "registry");
    const init = initPluginRegistry({ dir, registryId: "fixture" });
    const lines: string[] = [];
    vi.spyOn(console, "log").mockImplementation((...args: unknown[]) => { lines.push(args.join(" ")); });
    const program = new Command().exitOverride();
    registerRegistryRotateKey(program.command("registry"), "plugin");
    await program.parseAsync(["registry", "rotate-key", "--dir", dir, "--registry-key", init.keyPath, "--key-out", join(base, "new.key")], { from: "user" });
    const index = JSON.parse(readFileSync(join(dir, "index.json"), "utf8"));
    const text = lines.join("\n");
    expect(text).toContain(`fingerprint: ${index.registry.issuerFingerprint}`);
    expect(text).toContain(`key: ${join(base, "new.key")}`);
    expect(text).toMatch(/every client must pin the new fingerprint again, out of band/i);
    expect(text).toContain(`remove the retired fingerprint ${init.fingerprint} from its pins and trust lists`);
  });

  test("rotate-key moves a key an earlier build left in the directory out without asking to rotate again", () => {
    const base = root(), dir = join(base, "registry");
    const init = initPluginRegistry({ dir, registryId: "fixture" });
    const legacy = join(dir, "registry.key");
    renameSync(init.keyPath, legacy);
    const lines: string[] = [];
    vi.spyOn(console, "log").mockImplementation((...args: unknown[]) => { lines.push(args.join(" ")); });
    rotatePluginRegistryKey({ dir, registryKeyPath: legacy });
    expect(existsSync(legacy)).toBe(false);
    expect(existsSync(init.keyPath)).toBe(true);
    expect(lines.join("\n")).toContain(`Moved the registry private key out of the served directory to ${init.keyPath}`);
    expect(lines.join("\n")).not.toMatch(/treat that key as exposed/);
  });
});

describe("bench registry rotate-key", () => {
  test("a key change that is refused before it writes leaves the registry and the key folder as they were", () => {
    const dir = join(root(), "registry");
    const init = initBenchRegistry({ dir, registryId: "fixture" });
    const before = snapshot(dir), keysBefore = readdirSync(join(amcHome, "registry-keys"));
    let calls = 0;
    const beforePublish = () => { calls += 1; if (calls === 2) throw new Error("guard"); };
    expect(() => rotateBenchRegistryKey({ dir, registryKeyPath: init.keyPath }, { beforePublish })).toThrow(/guard/);
    expect(snapshot(dir)).toEqual(before);
    expect(readdirSync(join(amcHome, "registry-keys"))).toEqual(keysBefore);
  });

  test("rotates without a new index field and refuses content signed with the old key", () => {
    const workspace = root();
    initWorkspace({ workspacePath: workspace, trustBoundaryMode: "isolated" });
    pinWorkspaceMonitor(workspace);
    initBenchPolicy(workspace);
    const bench = createBenchArtifact({ workspace, scope: "workspace", outFile: "source.amcbench", windowDays: 30 }).outFile;
    const dir = join(workspace, "registry");
    const init = initBenchRegistry({ dir, registryId: "fixture" });
    const oldPub = readFileSync(init.pubPath, "utf8"), oldKey = readFileSync(init.keyPath, "utf8");

    const before = snapshot(dir), keysBefore = registryKeys(dir);
    const other = join(workspace, "other.key");
    writeFileSync(other, generateKeyPairSync("ed25519").privateKey.export({ format: "pem", type: "pkcs8" }).toString(), { mode: 0o600 });
    expect(() => rotateBenchRegistryKey({ dir, registryKeyPath: other })).toThrow(/does not match this registry's registry.pub/);
    expect(snapshot(dir)).toEqual(before);

    const out = rotateBenchRegistryKey({ dir, registryKeyPath: init.keyPath });
    const newPub = readFileSync(join(dir, "registry.pub"), "utf8");
    expect(out.retiredFingerprint).toBe(init.fingerprint);
    expect(out.keyPath).toBe(join(amcHome, "registry-keys", `bench-registry-${out.fingerprint}.key`));
    const index = JSON.parse(readFileSync(join(dir, "index.json"), "utf8"));
    expect(index.registry.issuerFingerprint).toBe(out.fingerprint);
    expect(registryKeys(dir)).toEqual(keysBefore);
    expect(verifyBenchRegistry(dir, seal(newPub)).ok).toBe(true);
    expect(verifyBenchRegistry(dir, pinnedTrust([oldPub, newPub].map((publicKeyPem) => ({ publicKeyPem, purposes: ["artifact-seal"] })))).errors).toEqual([]);

    const pinnedOld = verifyBenchRegistry(dir, seal(oldPub));
    expectOrdinaryRefusal(pinnedOld);
    expect(pinnedOld.report.issuerAdmission.signatures.map((s) => s.status)).toEqual(["not-pinned"]);
    const oldPubPath = join(workspace, "old.pub");
    writeFileSync(oldPubPath, oldPub);
    expectOrdinaryRefusal(verifyBenchRegistry(dir, seal(oldPub), oldPubPath));

    const forged = join(workspace, "forged");
    forgeWithOldKey(dir, forged, oldPub, oldKey, init.fingerprint);
    expect(verifyBenchRegistry(forged, seal(oldPub)).ok).toBe(true);
    expectOrdinaryRefusal(verifyBenchRegistry(forged, seal(newPub)));

    const rotated = snapshot(dir);
    expect(() => publishBenchToRegistry({ dir, benchFile: bench, registryKeyPath: init.keyPath })).toThrow(/does not sign for registry.pub/);
    expect(snapshot(dir)).toEqual(rotated);
    publishBenchToRegistry({ dir, benchFile: bench, registryKeyPath: out.keyPath });
    expect(verifyBenchRegistry(dir, seal(newPub)).ok).toBe(true);
  });
});
