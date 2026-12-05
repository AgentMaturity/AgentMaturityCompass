/**
 * HP-41 package sections: the installation record and the provider section inside a signed validation package, how
 * verification binds them to their controls, packages built before them, `--release` and `--against` on the CLI, and
 * the pinned-trust verdict the console list and download and `amc esign` give a package nobody pinned.
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Command } from "commander";
import YAML from "yaml";
import { afterEach, describe, expect, test, vi } from "vitest";
import { consoleValidationRoute } from "../../src/api/consoleReadRoutes2.js";
import { renderValidationBinder } from "../../src/audit/validationBinder.js";
import { registerValidationCommands } from "../../src/audit/validationCli.js";
import { buildValidationPackage, compareValidationWorkspace, verifyValidationPackage } from "../../src/audit/validationPackage.js";
import { getPrivateKeyPem, signHexDigest } from "../../src/crypto/keys.js";
import { processorRegistryPath, signProcessorRegistry } from "../../src/dataflow/processorRegistry.js";
import { registerEsignCommands } from "../../src/esign/esignCli.js";
import { workspaceSelfTrust } from "../../src/trust/trustContext.js";
import { sha256Hex } from "../../src/utils/hash.js";
import { canonicalize } from "../../src/utils/json.js";
import { initWorkspace } from "../../src/workspace.js";
import { operatorTrustHome } from "../helpers/trustContext.js";

/** "Before HP-41": a build with neither section and the catalogue without the provider requirement. */
const era = vi.hoisted(() => ({ old: false }));
vi.mock("../../src/compliance/validationCatalogues.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/compliance/validationCatalogues.js")>();
  return { ...actual, getValidationCatalogue: (type: Parameters<typeof actual.getValidationCatalogue>[0], providers?: boolean) => actual.getValidationCatalogue(type, era.old ? false : providers) };
});
vi.mock("../../src/compliance/validationProviders.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/compliance/validationProviders.js")>();
  return { ...actual, buildProviderSection: (...args: Parameters<typeof actual.buildProviderSection>) => (era.old ? undefined : actual.buildProviderSection(...args)) };
});
vi.mock("../../src/compliance/validationInstallation.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/compliance/validationInstallation.js")>();
  return { ...actual, checkInstalledRelease: (...args: Parameters<typeof actual.checkInstalledRelease>) => (era.old ? undefined : actual.checkInstalledRelease(...args)) };
});

const roots: string[] = [];
afterEach(() => {
  era.old = false;
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  process.exitCode = undefined;
  for (const path of roots.splice(0)) rmSync(path, { recursive: true, force: true });
});

function preparedWorkspace(): string {
  const root = mkdtempSync(join(tmpdir(), "amc-validation-sections-"));
  roots.push(root);
  const workspace = join(root, "workspace");
  vi.stubEnv("AMC_HOME", join(root, "amc-home"));
  vi.stubEnv("AMC_CONTROL_CHECKPOINT_DIR", join(root, "checkpoints"));
  vi.stubEnv("AMC_VAULT_PASSPHRASE", "validation-fixture-only");
  initWorkspace({ workspacePath: workspace, trustBoundaryMode: "isolated" });
  return workspace;
}

const build = (workspace: string, type: "iq-oq-pq" | "sr-11-7" | "annex-iv", out?: string) =>
  buildValidationPackage({ workspace, agentId: "default", since: 0, now: Date.now(), type, ...(out ? { out } : {}) });

type Built = Awaited<ReturnType<typeof build>>;
type Body = Built["artifact"]["body"];
/** The package with `edit` applied to its body, digests recomputed and re-signed with the workspace's own auditor key. */
function resigned(workspace: string, built: Built, edit: (body: Body) => void): Buffer {
  const parsed = JSON.parse(readFileSync(built.packagePath, "utf8")) as Built["artifact"];
  edit(parsed.body);
  const { binderSha256: _binder, packageDigestSha256: _digest, ...content } = parsed.body;
  parsed.body.packageDigestSha256 = sha256Hex(canonicalize(content));
  parsed.body.binderSha256 = sha256Hex(renderValidationBinder(parsed.body));
  parsed.digestSha256 = sha256Hex(canonicalize(parsed.body));
  parsed.signature = signHexDigest(parsed.digestSha256, getPrivateKeyPem(workspace, "artifact-seal"));
  return Buffer.from(canonicalize(parsed));
}

function processorRegister(workspace: string): void {
  mkdirSync(join(workspace, ".amc", "dataflow"), { recursive: true });
  writeFileSync(processorRegistryPath(workspace), YAML.stringify({ schemaVersion: "amc.dataflow-processors/v1", experimental: true,
    processors: [{ processorId: "p1", legalName: "Example Processor Inc.", contracts: [{ kind: "DPA", reference: "DPA-1", effective: "2026-01-01", expires: null, dataClasses: ["pii"] }] }],
    purposes: [{ purposeId: "support", allowedDataClasses: ["pii"], allowedTools: ["look"], allowedProcessors: ["p1"] }],
    bindings: [{ providerId: "anthropic", baseUrl: "https://api.anthropic.invalid", processorId: "p1", purposeId: "support" }] }));
  signProcessorRegistry(workspace);
}

describe("sections in a package", () => {
  test("an IQ package carries both sections, verifies as JSON and binder, and binds each to its control", async () => {
    const workspace = preparedWorkspace();
    const built = await build(workspace, "iq-oq-pq");
    const { body } = built.artifact;
    expect(body.installation).toMatchObject({ outcome: "not-qualified", release: null });
    expect(body.providers).toMatchObject({ records: [], unattributedResponses: 0, unverifiedSessions: 0,
      registers: { processors: { state: "missing" }, residency: { state: "missing" } } });
    expect(body.controls.find(control => control.controlId === "iq-installation")).toMatchObject({ state: "not evidenced",
      unmet: ["Installed AMC build identity", "Release verification tied to the bytes installed on this host"],
      unverifiable: [expect.objectContaining({ kind: "installed-release", id: "amc", reason: body.installation!.statement })] });
    const html = readFileSync(built.binderPath, "utf8");
    expect(html).toContain("<h2>Installation</h2>");
    expect(html).toContain("Not a qualified installation");
    expect(html).toContain("<h2>Model providers</h2>");
    expect(html).toContain("No model provider was declared or served requests in the window.");
    expect(verifyValidationPackage(readFileSync(built.packagePath), workspaceSelfTrust(workspace), Buffer.from(html))).toMatchObject({ ok: true, binderChecked: true });
    const annex = await build(workspace, "annex-iv", "annex.json");
    expect(annex.artifact.body.installation).toBeUndefined();
    expect(annex.artifact.body.providers).toBeDefined();
    expect(annex.artifact.body.controls.find(control => control.controlId === "annex-iv-1")!.unmet).toContain("Provider record for each provider that served requests");
  });

  test("a package built before these sections still verifies, JSON and binder", async () => {
    const workspace = preparedWorkspace();
    era.old = true;
    const iq = await build(workspace, "iq-oq-pq", "old-iq.json");
    const sr = await build(workspace, "sr-11-7", "old-sr.json");
    era.old = false;
    for (const old of [iq, sr]) {
      expect(old.artifact.body.installation).toBeUndefined();
      expect(old.artifact.body.providers).toBeUndefined();
      const html = readFileSync(old.binderPath);
      expect(html.toString()).not.toContain("<h2>Installation</h2>");
      expect(verifyValidationPackage(readFileSync(old.packagePath), workspaceSelfTrust(workspace), html)).toMatchObject({ ok: true, binderChecked: true });
    }
  });

  test("refuses a re-signed package whose section was edited, whose control disagrees with its section, or that adds an installation to a non-IQ package", async () => {
    const workspace = preparedWorkspace();
    const trust = workspaceSelfTrust(workspace);
    const iq = await build(workspace, "iq-oq-pq");
    expect(verifyValidationPackage(resigned(workspace, iq, () => undefined), trust).ok).toBe(true);
    const refused = { ok: false, reason: "Package evidence states, content digest or binder do not agree." };
    expect(verifyValidationPackage(resigned(workspace, iq, body => { body.installation!.statement = "Bound to a verified signed release."; }), trust)).toEqual(refused);
    // An IQ package carries the provider section for information only (no IQ control asks for it): an edit there is
    // caught by the signature, and a re-signed one is the signer's own statement.
    const bytes = readFileSync(iq.packagePath, "utf8");
    expect(verifyValidationPackage(Buffer.from(bytes.replace('"unattributedResponses":0', '"unattributedResponses":4')), trust).ok).toBe(false);
    expect(verifyValidationPackage(resigned(workspace, iq, body => {
      const control = body.controls.find(one => one.controlId === "iq-installation")!;
      control.unverifiable = control.unverifiable.filter(item => item.kind !== "installed-release");
    }), trust)).toEqual(refused);
    const sr = await build(workspace, "sr-11-7", "sr.json");
    expect(verifyValidationPackage(resigned(workspace, sr, body => { body.providers!.unattributedResponses = 4; }), trust)).toEqual(refused);
    expect(verifyValidationPackage(resigned(workspace, sr, body => {
      const control = body.controls.find(one => one.controlId === "sr-model-inventory")!;
      control.unmet = control.unmet.filter(label => !label.startsWith("Provider record"));
    }), trust)).toEqual(refused);
    expect(verifyValidationPackage(resigned(workspace, sr, body => { body.installation = iq.artifact.body.installation; }), trust)).toEqual(refused);
  });

  test("the binder renders both sections and escapes what they carry", () => {
    const attack = "<img src=x onerror=alert(1)>";
    const html = renderValidationBinder({ type: "iq-oq-pq", agentId: "a", generatedAt: 10, since: 1, notice: "n", packageDigestSha256: "a".repeat(64), evidenceKeys: [],
      controls: [], context: [], unverifiable: [],
      installation: { outcome: "failed", statement: `Release verification failed: ${attack}`,
        running: { version: "1", node: "22", platform: "darwin", arch: "arm64", moduleAbi: "127", installedTreeSha256: null, installedFiles: null, nativeModules: "not recorded: AMC computes no native module identity" },
        release: { bundleSha256: "b".repeat(64), manifestSha256: null, version: attack, commit: null, tag: null, dirty: true, sbomSha256: null, npmTgzSha256: null, signerKeyId: null,
          admission: "not-evaluated", admissionSource: null, integrityErrors: [attack], releaseTreeSha256: null, releaseFiles: null, missing: 0, changed: 1, extra: 0, differingPaths: [attack] } },
      providers: { records: [{ providerId: "anthropic", observed: { source: "observed in signed session evidence", routes: [] },
        declared: { source: "declared by the workspace", routes: [], residency: [],
          processors: [{ endpointOrigin: "https://x.invalid", processorId: "p", legalName: attack, contracts: [], reviewDate: "not held in the signed register" }] }, gaps: [attack] }],
        unattributedResponses: 2, unverifiedSessions: 1,
        registers: { processors: { path: ".amc/dataflow/processors.yaml", state: "verified", digestSha256: "c".repeat(64), source: "declared by the workspace" },
          residency: { path: ".amc/residency/destinations.yaml", state: "missing", digestSha256: null, source: "declared by the workspace" } } } });
    expect(html).not.toContain(attack);
    expect(html).toContain("&lt;img src=x onerror=alert(1)&gt;");
    expect(html).toContain("Release verification failed</strong>");
    expect(html).toContain("Gap · 2 completed responses could not be tied to a signed request header");
    expect(html).toContain("Gap · 1 sessions in the window did not verify; providers they used may be missing");
    expect(html).toContain("No completed requests in the window");
    expect(html).not.toMatch(/<script|<img/i);
  });

  test("--release is refused for SR 11-7 and Annex IV packages", async () => {
    const workspace = preparedWorkspace();
    const release = { file: join(workspace, "none.amcrelease"), trust: workspaceSelfTrust(workspace) };
    for (const type of ["sr-11-7", "annex-iv"] as const) {
      await expect(buildValidationPackage({ workspace, agentId: "default", since: 0, now: Date.now(), type, release })).rejects.toThrow("--release applies to an iq-oq-pq package only.");
    }
  });

  test("--against reports a changed provider section and carries the installation record forward", async () => {
    const workspace = preparedWorkspace();
    const built = await build(workspace, "iq-oq-pq");
    const same = await compareValidationWorkspace(built.artifact.body, workspace, workspaceSelfTrust(workspace));
    expect(same).toEqual({ matches: true, differences: [], installationCarriedForward: true });
    processorRegister(workspace);
    const changed = await compareValidationWorkspace(built.artifact.body, workspace, workspaceSelfTrust(workspace));
    expect(changed.matches).toBe(false);
    expect(changed.differences).toContainEqual({ controlId: "provider-records", expected: "recorded", actual: "changed", fields: ["providers"] });
  });
});

describe("validation CLI", () => {
  async function amc(workspace: string, ...args: string[]): Promise<{ out: string; err: string; code: number | undefined }> {
    const out: string[] = [], err: string[] = [];
    vi.spyOn(console, "log").mockImplementation((...a: unknown[]) => { out.push(a.join(" ")); });
    vi.spyOn(console, "error").mockImplementation((...a: unknown[]) => { err.push(a.join(" ")); });
    vi.spyOn(process, "cwd").mockReturnValue(workspace);
    const program = new Command("amc");
    registerValidationCommands(program.command("audit").command("binder"));
    registerEsignCommands(program);
    await program.parseAsync(args, { from: "user" });
    const code = process.exitCode === undefined ? undefined : Number(process.exitCode);
    process.exitCode = undefined;
    vi.restoreAllMocks();
    return { out: out.join("\n"), err: err.join("\n"), code };
  }
  const validation = ["audit", "binder", "validation"];

  test("refuses --release-pubkey without --release, and records a source checkout as not qualified with --release", async () => {
    const workspace = preparedWorkspace();
    const refused = await amc(workspace, ...validation, "build", "--type", "iq-oq-pq", "--agent", "default", "--release-pubkey", "key.pub", "--json");
    expect(refused.code).toBe(1);
    expect(JSON.parse(refused.out)).toEqual({ ok: false, reason: "Use --release-pubkey with --release." });
    writeFileSync(join(workspace, "release.amcrelease"), "not a bundle");
    const built = await amc(workspace, ...validation, "build", "--type", "iq-oq-pq", "--agent", "default", "--release", "release.amcrelease", "--json");
    expect(built.code).toBeUndefined();
    expect(JSON.parse(built.out).artifact.body.installation.statement).toContain("runs from a source checkout or has no on-disk npm package");
  });

  test("verify --against says the installation record was carried forward", async () => {
    const workspace = preparedWorkspace();
    const built = await build(workspace, "iq-oq-pq", "review.json");
    const shown = await amc(workspace, ...validation, "verify", built.packagePath, "--pubkey", join(workspace, ".amc/keys/artifact-seal.pub"), "--against", workspace);
    expect(shown.code).toBeUndefined();
    expect(shown.out).toContain("The workspace control evidence matches.");
    expect(shown.out).toContain("The installation record was carried forward from the package, not checked again.");
  });

  test("esign refuses a package whose signer the operator has not pinned, before any signing step", async () => {
    const workspace = preparedWorkspace();
    const built = await build(workspace, "annex-iv");
    const token = join(workspace, "no-session-token");
    const sign = ["esign", "sign", "--validation-package", built.packagePath, "--meaning", "review", "--session-token-file", token, "--json"];
    const unpinned = await amc(workspace, ...sign);
    expect(unpinned.code).toBe(1);
    expect(JSON.parse(unpinned.out).error).toBe("The validation package does not verify: The signer was not admitted. Use a public key pinned independently of the package.");
    const verifyUnpinned = await amc(workspace, "esign", "verify", "--validation-package", built.packagePath, "--json");
    expect(JSON.parse(verifyUnpinned.out).error).toContain("The validation package does not verify");
    const home = operatorTrustHome([{ publicKeyPem: readFileSync(join(workspace, ".amc/keys/artifact-seal.pub"), "utf8"), purposes: ["artifact-seal"] }]);
    roots.push(home);
    vi.stubEnv("AMC_HOME", home);
    const pinned = await amc(workspace, ...sign);
    expect(JSON.parse(pinned.out).error).not.toContain("does not verify");
  });
});

describe("console validation packages", () => {
  async function route(workspace: string, rest: string): Promise<{ status: number; json: { ok: boolean; data?: { packages: Array<Record<string, unknown>> }; error?: string } }> {
    let status = 0, sent = "";
    const res = { setHeader: () => undefined, writeHead: (code: number) => { status = code; return res; }, end: (data: unknown) => { sent = String(data); }, headersSent: false };
    expect(await consoleValidationRoute(rest, { url: rest, headers: {} } as unknown as IncomingMessage, res as unknown as ServerResponse, workspace)).toBe(true);
    return { status, json: JSON.parse(sent) as never };
  }

  test("lists and offers a package only when its signer is pinned by the operator", async () => {
    const workspace = preparedWorkspace();
    const built = await build(workspace, "annex-iv");
    const name = built.packagePath.split("/").at(-1)!;
    const listed = await route(workspace, "/validation/packages");
    expect(listed.json.data!.packages).toEqual([{ name, verified: false, reason: "The signer was not admitted. Use a public key pinned independently of the package." }]);
    const download = await route(workspace, `/validation/packages/${name}`);
    expect(download.status).toBe(409);
    expect(download.json.error).toBe("The package does not verify, so it is not offered: The signer was not admitted. Use a public key pinned independently of the package.");
    const home = operatorTrustHome([{ publicKeyPem: readFileSync(join(workspace, ".amc/keys/artifact-seal.pub"), "utf8"), purposes: ["artifact-seal"] }]);
    roots.push(home);
    vi.stubEnv("AMC_HOME", home);
    expect((await route(workspace, "/validation/packages")).json.data!.packages[0]).toMatchObject({ name, verified: true, binder: true, type: "annex-iv" });
  });
});
