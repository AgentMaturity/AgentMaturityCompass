/**
 * HP-41 installed-release binding: the three outcomes of `checkInstalledRelease` against real signed release bundles.
 * Under vitest this module runs from a source checkout, which is never called installed; `node:url` is redirected for
 * that one lookup so the module sees a throwaway installed package root instead.
 */
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { checkInstalledRelease, installationObservations } from "../../src/compliance/validationInstallation.js";
import { verifyReleaseBundle } from "../../src/release/releaseVerifier.js";
import { amcVersion } from "../../src/version.js";
import { releaseManifestSchema, type ReleaseManifest } from "../../src/release/releaseSchema.js";
import { signReleaseManifest } from "../../src/release/releaseSigner.js";
import { sha256Hex } from "../../src/utils/hash.js";
import { pinnedTrust } from "../helpers/trustContext.js";
import { tinyReleaseBundle, type TinyReleaseBundle } from "../helpers/tinyReleaseBundle.js";
import { distrustEntry } from "../trust/trustFixtures.js";

const fake = vi.hoisted(() => ({ root: null as string | null }));
const ROOT_HREF = new URL("../../", pathToFileURL(resolve("src/compliance/validationInstallation.ts"))).href;
vi.mock("node:url", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:url")>();
  return { ...actual, fileURLToPath: (url: string | URL) => (fake.root !== null && String(url) === ROOT_HREF ? fake.root : actual.fileURLToPath(url)) };
});

let dir: string, bundle: TinyReleaseBundle, older: TinyReleaseBundle, pristine: string;
const tar = (...args: string[]) => { const out = spawnSync("tar", args, { encoding: "utf8" }); expect(out.status, out.stderr).toBe(0); };

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "amc-iq-install-"));
  mkdirSync(join(dir, "current"));
  mkdirSync(join(dir, "older"));
  bundle = tinyReleaseBundle(join(dir, "current"), amcVersion);
  older = tinyReleaseBundle(join(dir, "older"), "0.0.1");
  // The installed package: exactly the npm package inside the signed release.
  const unpacked = join(dir, "unpacked");
  mkdirSync(unpacked);
  tar("-xzf", bundle.file, "-C", unpacked);
  tar("-xzf", join(unpacked, "amc-release", "artifacts", "npm", `agent-maturity-compass-${amcVersion}.tgz`), "-C", unpacked);
  pristine = join(unpacked, "package");
}, 120_000);
afterAll(() => { rmSync(dir, { recursive: true, force: true }); });

let installed: string;
beforeEach(() => {
  installed = join(dir, `installed-${Math.random().toString(16).slice(2)}`);
  cpSync(pristine, installed, { recursive: true });
  fake.root = installed;
});

const pinned = (pem = bundle.publicKeyPem) => pinnedTrust([{ publicKeyPem: pem, purposes: ["release"] }]);
const check = (file = bundle.file, trust = pinned()) => checkInstalledRelease({ file, trust });

/** A copy of `source` with its amc-release tree changed, repacked as a well-formed bundle. */
function variant(source: string, name: string, mutate: (root: string) => void): string {
  const top = join(dir, `variant-${name}`);
  mkdirSync(top);
  tar("-xzf", source, "-C", top);
  mutate(join(top, "amc-release"));
  const out = join(dir, `${name}.amcrelease`);
  tar("-czf", out, "-C", top, ".");
  return out;
}

describe("bound", () => {
  it("binds a matching install to a verified release under an admitted key; the record says what it covers", () => {
    const record = check();
    expect(record.outcome).toBe("bound");
    expect(record.statement).toBe("Bound to a verified signed release: every file of the signed npm package matches the installed bytes. Dependencies under node_modules are not covered.");
    expect(record.release).toMatchObject({ version: amcVersion, admission: "admitted", signerKeyId: bundle.keyId, missing: 0, changed: 0, extra: 0, differingPaths: [], integrityErrors: [] });
    expect(record.release!.bundleSha256).toMatch(/^[a-f0-9]{64}$/);
    expect(record.running.installedTreeSha256).toBe(record.release!.releaseTreeSha256);
    expect(installationObservations(record).verified[0]!.reference).toMatchObject({ kind: "installed-release", outcome: "support", facts: { outcome: "bound" } });
  });

  it("ignores the installed package's own node_modules", () => {
    mkdirSync(join(installed, "node_modules", "dep"), { recursive: true });
    writeFileSync(join(installed, "node_modules", "dep", "index.js"), "1");
    expect(check().outcome).toBe("bound");
  });
});

describe("not a qualified installation", () => {
  it("without --release, from a source checkout, or with no admitted release key", () => {
    const none = checkInstalledRelease();
    expect(none).toMatchObject({ outcome: "not-qualified", release: null });
    expect(none.statement).toContain("No signed release bundle was supplied (--release).");
    expect(installationObservations(none)).toMatchObject({ verified: [], unverifiable: [{ kind: "installed-release", id: "amc", reason: none.statement }] });
    fake.root = null;
    expect(check().statement).toContain("runs from a source checkout or has no on-disk npm package");
    fake.root = installed;
    const unpinned = check(bundle.file, pinnedTrust([]));
    expect(unpinned.outcome).toBe("not-qualified");
    expect(unpinned.statement).toContain("could not be checked against an admitted release key (not-pinned)");
  });

  it("for a single binary or a package of another version on disk (no npm package to compare)", () => {
    writeFileSync(join(installed, "package.json"), JSON.stringify({ name: "agent-maturity-compass", version: "0.0.0-other" }));
    expect(check().statement).toContain("has no on-disk npm package to compare");
  });

  it("for an unreadable bundle", () => {
    const junk = join(dir, "junk.amcrelease");
    writeFileSync(junk, "not a tar archive");
    const record = check(junk);
    expect(record).toMatchObject({ outcome: "not-qualified", release: { manifestSha256: null, integrityErrors: ["the bundle could not be read or parsed"] } });
    expect(record.statement).toContain("The release bundle could not be read.");
  });

  it("when the npm package a verified, signed manifest names cannot be extracted", () => {
    const record = check(variant(bundle.file, "junk-npm", (root) => {
      const npm = join(root, "artifacts", "npm", `agent-maturity-compass-${amcVersion}.tgz`);
      // A valid archive with no package/ folder: it passes the content scan, but holds no npm package to compare.
      const odd = join(dir, "odd-npm");
      mkdirSync(join(odd, "other"), { recursive: true });
      writeFileSync(join(odd, "other", "index.js"), "1");
      tar("-czf", npm, "-C", odd, "other");
      const manifest = JSON.parse(readFileSync(join(root, "manifest.json"), "utf8")) as ReleaseManifest;
      const resigned = { ...manifest, artifacts: { ...manifest.artifacts, npmTgzSha256: sha256Hex(readFileSync(npm)) } };
      writeFileSync(join(root, "manifest.json"), JSON.stringify(resigned, null, 2));
      writeFileSync(join(root, "manifest.sig"), signReleaseManifest(resigned, readFileSync(join(dir, "current", "signing.pem"), "utf8")));
    }));
    expect(record.release!.integrityErrors).toEqual([]);
    expect(record.outcome).toBe("not-qualified");
    expect(record.statement).toContain("could not be extracted for comparison");
  });

  it("but fails a bundle that lacks a signed artifact, without a raw error text in the record", () => {
    const record = checkInstalledRelease({ file: variant(bundle.file, "no-npm", (root) => {
      rmSync(join(root, "artifacts", "npm", `agent-maturity-compass-${amcVersion}.tgz`));
    }), trust: pinned() });
    expect(record.outcome).toBe("failed");
    expect(record.release!.integrityErrors).toContain("npm tgz digest mismatch");
    expect(JSON.stringify(record)).not.toContain(dir);
  });
});

describe("failed", () => {
  it("for a changed, a missing or an extra installed file, naming the counts", () => {
    writeFileSync(join(installed, "dist", "index.js"), "export const clean = false;\n");
    expect(check()).toMatchObject({ outcome: "failed", release: { changed: 1, missing: 0, extra: 0, differingPaths: ["dist/index.js"] } });
    rmSync(join(installed, "dist", "index.js"));
    expect(check()).toMatchObject({ outcome: "failed", release: { changed: 0, missing: 1, extra: 0 } });
    writeFileSync(join(installed, "dist", "index.js"), readFileSync(join(pristine, "dist", "index.js")));
    writeFileSync(join(installed, "dist", "planted.js"), "1");
    const extra = check();
    expect(extra).toMatchObject({ outcome: "failed", release: { extra: 1, differingPaths: ["dist/planted.js"] } });
    expect(extra.statement).toBe("Release verification failed: the installed bytes differ from the signed release (0 changed, 0 missing, 1 extra).");
    expect(installationObservations(extra).verified[0]!.reference).toMatchObject({ outcome: "violation", facts: { outcome: "failed" } });
  });

  it("for a symlink where the release has a file", () => {
    rmSync(join(installed, "dist", "index.js"));
    symlinkSync(join(pristine, "dist", "index.js"), join(installed, "dist", "index.js"));
    expect(check()).toMatchObject({ outcome: "failed", release: { changed: 1 } });
  });

  it("for an installed tree over the file-count or size bound: never read as not qualified", () => {
    writeFileSync(join(installed, "dist", "big.bin"), "");
    truncateSync(join(installed, "dist", "big.bin"), 513 * 1024 * 1024);
    const record = check();
    expect(record.outcome).toBe("failed");
    expect(record.statement).toContain("holds more than 20000 entries or 512 MiB");
    expect(record.running.installedTreeSha256).toBeNull();
  });

  it("for a version mismatch between the release and the running build", () => {
    const record = check(older.file, pinned(older.publicKeyPem));
    expect(record.outcome).toBe("failed");
    expect(record.statement).toBe(`Release verification failed: the release is version 0.0.1, the running build is ${amcVersion}.`);
  });

  it("for a bad signature", () => {
    const record = check(variant(bundle.file, "bad-sig", (root) => {
      const manifest = JSON.parse(readFileSync(join(root, "manifest.json"), "utf8")) as { package: { git: { commit: string } } };
      manifest.package.git.commit = "f".repeat(40);
      writeFileSync(join(root, "manifest.json"), JSON.stringify(manifest, null, 2));
    }));
    expect(record).toMatchObject({ outcome: "failed", release: { integrityErrors: ["manifest signature verification failed"] } });
  });

  it("for a distrusted or revoked release key", () => {
    const distrusted = check(bundle.file, pinnedTrust([{ publicKeyPem: bundle.publicKeyPem, purposes: ["release"] }], { distrust: [distrustEntry(bundle.keyId)] }));
    expect(distrusted).toMatchObject({ outcome: "failed", release: { admission: "distrusted" } });
    expect(distrusted.statement).toBe("Release verification failed: the release key is distrusted.");
    const revoked = check(bundle.file, pinnedTrust([], { lists: [{ type: "amc.trust-list", version: 1, listId: "ops", sequence: 1,
      issuedAt: "2026-01-01T00:00:00.000Z", expiresAt: "2099-01-01T00:00:00.000Z", distrust: [],
      entries: [{ keyId: bundle.keyId, algorithm: "ed25519", publicKeyPem: bundle.publicKeyPem, purposes: ["release"], subject: "release key",
        validFrom: "2026-01-01T00:00:00.000Z", validTo: null, source: "operator", revokedAt: "2026-02-01T00:00:00.000Z", revocationReason: "key-compromise" }] }] }));
    expect(revoked).toMatchObject({ outcome: "failed", release: { admission: "revoked" } });
  });
});

describe("the bundle digest a record names", () => {
  it("is of the bytes that were verified, even when the bundle file is replaced while it is checked", () => {
    const copy = join(dir, "racing.amcrelease");
    cpSync(bundle.file, copy);
    const verified = sha256Hex(readFileSync(copy));
    const result = verifyReleaseBundle(copy, pinned(), undefined, () => { writeFileSync(copy, "replaced while verifying"); });
    expect(result.ok).toBe(true);
    expect(result.report.artifact.sha256).toBe(verified);
  });
});

describe("a release version that would lead out of the bundle", () => {
  /** A copy of the bundle whose manifest version is `version`, re-signed by the bundle's own key. */
  const withVersion = (name: string, version: string, before: (root: string) => void = () => undefined) => variant(bundle.file, name, (root) => {
    before(root);
    const manifest = JSON.parse(readFileSync(join(root, "manifest.json"), "utf8")) as ReleaseManifest;
    const changed = { ...manifest, package: { ...manifest.package, version } };
    writeFileSync(join(root, "manifest.json"), JSON.stringify(changed, null, 2));
    writeFileSync(join(root, "manifest.sig"), signReleaseManifest(changed, readFileSync(join(dir, "current", "signing.pem"), "utf8")));
  });

  it("is refused at parse: the inspect callback never runs and no manifest is returned", () => {
    const inspect = vi.fn();
    const result = verifyReleaseBundle(withVersion("parent-step-version", join("..", "outside-version")), pinned(), undefined, inspect);
    expect(inspect).not.toHaveBeenCalled();
    expect(result.manifest).toBeUndefined();
    expect(result.ok).toBe(false);
  });

  it("does not let the installed-release check extract an npm archive outside the bundle", () => {
    // The copy sits in a scratch folder under this test's folder; the version reaches it from the verifier's layout.
    const scratch = join(dir, "outside-package");
    mkdirSync(scratch);
    cpSync(join(dir, "unpacked", "amc-release", "artifacts", "npm", `agent-maturity-compass-${amcVersion}.tgz`), join(scratch, "outside-package.tgz"));
    const npmDir = join(tmpdir(), "made-up-child", "extracted", "amc-release", "artifacts", "npm", "agent-maturity-compass-");
    const version = `/${relative(npmDir, join(scratch, "outside-package")).split(sep).join("/")}`;
    const record = check(withVersion("outside-version", version));
    expect(record.release!.manifestSha256).toBeNull();
    expect(record.release!.releaseTreeSha256).toBeNull();
    expect(record.release!.integrityErrors).toEqual(["the bundle could not be read or parsed"]);
  });

  it.each(["a\\b", "a\u0000b", ".", ".."])("refuses the version %j at parse, on every platform", (version) => {
    expect(releaseManifestSchema.shape.package.shape.version.safeParse(version).success).toBe(false);
  });
});

describe("release versions that stay one path piece", () => {
  it("accepts a version with a build part at parse", () => {
    expect(releaseManifestSchema.shape.package.shape.version.safeParse("1.0.0+build.5").success).toBe(true);
  });

  it.each(["1.0.0-rc.1", "1.0.0+build.5"])("a release at %s is created and verifies with that version", (version) => {
    const root = join(dir, `piece-${version}`);
    mkdirSync(root);
    const made = tinyReleaseBundle(root, version);
    const result = verifyReleaseBundle(made.file, pinned(made.publicKeyPem));
    expect(result.errors).toEqual([]);
    expect(result.ok).toBe(true);
    expect(result.summary?.version).toBe(version);
  }, 120_000);
});
