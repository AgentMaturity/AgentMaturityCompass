/**
 * HP-41 installed-release binding for IQ packages. The package records the running build and, when the operator
 * supplies the signed .amcrelease it was installed from, compares every file of the release's verified npm package
 * with the installed package bytes. Three outcomes, never collapsed: bound (verified signed release, bytes match),
 * not-qualified (no bundle, no on-disk package, or a release key nobody admitted), failed (a check ran and disagreed).
 * No network. Dependencies under node_modules are outside the comparison.
 */
import { lstatSync, readdirSync, readFileSync } from "node:fs";
import { arch, platform, versions } from "node:process";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { verifyReleaseBundle } from "../release/releaseVerifier.js";
import { cleanupDir, collectFiles, fileSha256, mkTmp, runTarExtract } from "../release/releaseUtils.js";
import type { TrustContext } from "../trust/index.js";
import { isKeyRefused } from "../trust/signatureCheck.js";
import { sha256Hex } from "../utils/hash.js";
import { canonicalize } from "../utils/json.js";
import { amcVersion } from "../version.js";
import type { ValidationCollection } from "./validationControlEvidence.js";

const MAX_ENTRIES = 20_000;
const MAX_BYTES = 512 * 1024 * 1024;
const MAX_LISTED = 20;
const KIND = "installed-release";
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const count = z.number().int().nonnegative();
const note = z.string().min(1).max(2000);

export const installationRecordSchema = z.strictObject({
  outcome: z.enum(["bound", "not-qualified", "failed"]),
  statement: note,
  running: z.strictObject({
    version: z.string().min(1).max(128), node: z.string().min(1).max(64), platform: z.string().min(1).max(64),
    arch: z.string().min(1).max(64), moduleAbi: z.string().min(1).max(32),
    installedTreeSha256: digest.nullable(), installedFiles: count.nullable(),
    nativeModules: z.literal("not recorded: AMC computes no native module identity")
  }),
  release: z.strictObject({
    bundleSha256: digest, manifestSha256: digest.nullable(), version: z.string().max(128).nullable(),
    commit: z.string().max(128).nullable(), tag: z.string().max(256).nullable(), dirty: z.boolean().nullable(),
    sbomSha256: digest.nullable(), npmTgzSha256: digest.nullable(), signerKeyId: z.string().max(128).nullable(),
    admission: z.string().max(64), admissionSource: z.string().max(64).nullable(),
    integrityErrors: z.array(note).max(MAX_LISTED), releaseTreeSha256: digest.nullable(), releaseFiles: count.nullable(),
    missing: count, changed: count, extra: count, differingPaths: z.array(z.string().max(1024)).max(MAX_LISTED)
  }).nullable()
});
export type InstallationRecord = z.infer<typeof installationRecordSchema>;
type ReleaseFacts = NonNullable<InstallationRecord["release"]>;
type Tree = { files: Map<string, string>; digest: string } | null;
/** An installed tree over the bounds: more than a release can hold, so it is never read as "could not be checked". */
const OVER_BOUNDS = "over-bounds";
type Installed = Tree | typeof OVER_BOUNDS;

const NOT_QUALIFIED = "Development or unverifiable build: not a qualified installation.";
const COVERAGE = "Dependencies under node_modules are not covered.";

/** The installed AMC package root, or null for a build with no on-disk npm package (single binary, source checkout). */
function installedRoot(): string | null {
  try {
    const root = fileURLToPath(new URL("../../", import.meta.url));
    // A published package carries neither; a checkout is never walked or called installed.
    if (lstatSync(join(root, ".git"), { throwIfNoEntry: false }) || lstatSync(join(root, "src"), { throwIfNoEntry: false })) return null;
    const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as { name?: unknown; version?: unknown };
    return pkg.name === "agent-maturity-compass" && pkg.version === amcVersion ? root : null;
  } catch {
    return null;
  }
}

/** Every entry under root except the package's own node_modules and .git. A link or special file is kept as a marker. */
function readTree(root: string): Installed {
  const files = new Map<string, string>();
  let bytes = 0;
  const walk = (dir: string, rel: string): boolean => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = rel ? `${rel}/${entry.name}` : entry.name;
      if (!rel && (entry.name === "node_modules" || entry.name === ".git")) continue;
      if (files.size >= MAX_ENTRIES) return false;
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!walk(full, path)) return false;
      } else if (entry.isFile()) {
        bytes += lstatSync(full).size;
        if (bytes > MAX_BYTES) return false;
        files.set(path, fileSha256(full));
      } else {
        files.set(path, "not-a-regular-file");
      }
    }
    return true;
  };
  try {
    if (!walk(root, "")) return OVER_BOUNDS;
  } catch {
    return null;
  }
  const lines = [...files].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([path, sha]) => `${path}\0${sha}\n`);
  return { files, digest: sha256Hex(lines.join("")) };
}

function runningBuild(installed: Installed): InstallationRecord["running"] {
  const tree = installed === OVER_BOUNDS ? null : installed;
  return { version: amcVersion, node: versions.node, platform, arch, moduleAbi: versions.modules,
    installedTreeSha256: tree?.digest ?? null, installedFiles: tree?.files.size ?? null,
    nativeModules: "not recorded: AMC computes no native module identity" };
}

function compareTrees(release: NonNullable<Tree>, installed: NonNullable<Tree>) {
  const missing: string[] = [], changed: string[] = [], extra: string[] = [];
  for (const [path, sha] of release.files) {
    const actual = installed.files.get(path);
    if (actual === undefined) missing.push(path); else if (actual !== sha) changed.push(path);
  }
  for (const path of installed.files.keys()) if (!release.files.has(path)) extra.push(path);
  return { missing: missing.length, changed: changed.length, extra: extra.length,
    differingPaths: [...changed, ...missing, ...extra].sort().slice(0, MAX_LISTED) };
}

/** Extracts the verified npm package inside the release bundle and hashes its files, or null when that fails. */
function releaseTree(bundleRoot: string, version: string): Tree {
  const tmp = mkTmp("amc-iq-release-");
  try {
    runTarExtract(join(bundleRoot, "artifacts", "npm", `agent-maturity-compass-${version}.tgz`), tmp);
    const root = join(tmp, "package");
    const files = new Map(collectFiles(root).map(path => [path, fileSha256(join(root, path))] as const));
    if (files.size === 0) return null;
    const lines = [...files].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([path, sha]) => `${path}\0${sha}\n`);
    return { files, digest: sha256Hex(lines.join("")) };
  } catch {
    return null;
  } finally {
    cleanupDir(tmp);
  }
}

const FIXED_ERRORS = new Set(["manifest signature verification failed", "secret scan report is invalid",
  "secret scan report does not establish a passing scan", "bundle content secret scan failed"]);

/** Verifier errors in fixed words: raw exception text can carry local paths into a shared package. */
function fixedWording(error: string): string {
  const mismatch = /^(npm tgz|sbom|licenses|provenance|secret scan|docker metadata) sha mismatch/.exec(error);
  if (mismatch) return `${mismatch[1]} digest mismatch`;
  return FIXED_ERRORS.has(error) ? error : "the bundle could not be read or parsed";
}

function record(outcome: InstallationRecord["outcome"], statement: string, tree: Installed, release: ReleaseFacts | null): InstallationRecord {
  return installationRecordSchema.parse({ outcome, statement: statement.slice(0, 2000), running: runningBuild(tree), release });
}

function verdict(facts: ReleaseFacts, ok: boolean, refused: boolean, installed: Installed, releaseFiles: Tree): [InstallationRecord["outcome"], string] {
  if (facts.manifestSha256 === null) return ["not-qualified", `${NOT_QUALIFIED} The release bundle could not be read.`];
  if (facts.integrityErrors.length > 0) return ["failed", `Release verification failed: ${facts.integrityErrors[0]}`];
  if (refused) return ["failed", `Release verification failed: the release key is ${facts.admission}.`];
  if (facts.admission !== "admitted" || facts.admissionSource === "workspace-self") {
    return ["not-qualified", `${NOT_QUALIFIED} The release signature could not be checked against an admitted release key (${facts.admission}). Pin it with --release-pubkey or a trusted list.`];
  }
  if (!ok) return ["not-qualified", `${NOT_QUALIFIED} The release verifier did not report a trusted result.`];
  if (facts.version !== amcVersion) return ["failed", `Release verification failed: the release is version ${facts.version}, the running build is ${amcVersion}.`];
  if (installed === null) return ["not-qualified", `${NOT_QUALIFIED} The installed package files could not be read.`];
  if (releaseFiles === null) return ["not-qualified", `${NOT_QUALIFIED} The npm package inside the verified release could not be extracted for comparison.`];
  if (installed === OVER_BOUNDS) {
    return ["failed", `Release verification failed: the installed package holds more than ${MAX_ENTRIES} entries or ${MAX_BYTES / 1024 / 1024} MiB, so it is not the signed release.`];
  }
  if (facts.missing + facts.changed + facts.extra > 0 || installed.digest !== releaseFiles.digest) {
    return ["failed", `Release verification failed: the installed bytes differ from the signed release (${facts.changed} changed, ${facts.missing} missing, ${facts.extra} extra).`];
  }
  return ["bound", `Bound to a verified signed release: every file of the signed npm package matches the installed bytes. ${COVERAGE}`];
}

/** Builds the IQ installation record. Without a bundle the build is never called qualified. */
export function checkInstalledRelease(release?: { file: string; trust: TrustContext; pubkey?: string }): InstallationRecord {
  const root = installedRoot();
  const installed = root === null ? null : readTree(root);
  if (!release) return record("not-qualified", `${NOT_QUALIFIED} No signed release bundle was supplied (--release).`, installed, null);
  if (root === null) return record("not-qualified", `${NOT_QUALIFIED} This build runs from a source checkout or has no on-disk npm package to compare.`, null, null);
  const seen: { tree: Tree; manifestSha256: string | null } = { tree: null, manifestSha256: null };
  const result = verifyReleaseBundle(release.file, release.trust, release.pubkey, (bundleRoot, manifest) => {
    try {
      seen.manifestSha256 = sha256Hex(readFileSync(join(bundleRoot, "manifest.json")));
      seen.tree = releaseTree(bundleRoot, manifest.package.version);
    } catch {
      seen.tree = null;
    }
  });
  const releaseFiles = seen.tree;
  const signature = result.report.issuerAdmission.signatures[0];
  const compared = releaseFiles !== null && installed !== null && installed !== OVER_BOUNDS ? compareTrees(releaseFiles, installed)
    : { missing: 0, changed: 0, extra: 0, differingPaths: [] };
  const manifest = result.manifest;
  const facts: ReleaseFacts = {
    bundleSha256: result.report.artifact.sha256, manifestSha256: seen.manifestSha256, version: manifest?.package.version ?? null,
    commit: manifest?.package.git.commit ?? null, tag: manifest?.package.git.tag ?? null, dirty: manifest?.package.git.dirty ?? null,
    sbomSha256: manifest?.artifacts.sbomSha256 ?? null, npmTgzSha256: manifest?.artifacts.npmTgzSha256 ?? null,
    signerKeyId: signature?.keyId ?? null, admission: signature?.status ?? "not-evaluated", admissionSource: signature?.source ?? null,
    integrityErrors: [...new Set(result.errors.map(fixedWording))].slice(0, MAX_LISTED),
    releaseTreeSha256: releaseFiles?.digest ?? null, releaseFiles: releaseFiles?.files.size ?? null, ...compared
  };
  const [outcome, statement] = verdict(facts, result.ok, signature !== undefined && isKeyRefused(signature), installed, releaseFiles);
  return record(outcome, statement, installed, facts);
}

/** The observation an installation record contributes to the IQ installation control; derived again at verification. */
export function installationObservations(installation: InstallationRecord | undefined): Pick<ValidationCollection, "verified" | "unverifiable"> {
  if (installation === undefined) return { verified: [], unverifiable: [] };
  const digestSha256 = sha256Hex(canonicalize(installation));
  if (installation.outcome === "not-qualified") {
    return { verified: [], unverifiable: [{ kind: KIND, id: "amc", reason: installation.statement, digestSha256 }] };
  }
  return { verified: [{ reference: { kind: KIND, id: installation.release?.version ?? "amc", digestSha256, ts: null,
    outcome: installation.outcome === "bound" ? "support" : "violation",
    facts: { outcome: installation.outcome, manifestSha256: installation.release?.manifestSha256 ?? null,
      commit: installation.release?.commit ?? null, installedTreeSha256: installation.running.installedTreeSha256 } } }],
  unverifiable: [] };
}
