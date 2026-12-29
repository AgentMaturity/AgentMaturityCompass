import { closeSync, constants, fstatSync, lstatSync, openSync, readSync } from "node:fs";
import { isIP } from "node:net";
import { realpathSync } from "node:fs";
import { isAbsolute, join, relative, resolve } from "node:path";
import YAML from "yaml";
import { z } from "zod";
import { parseDeploymentProfile } from "../catalog/compiler/compile.js";
import { captureConfigSignatureAuthority, withConfigSignaturePairLock } from "../config/configSignaturePair.js";
import { readContainedOrNull, writeContained } from "../utils/containedFs.js";
import { getSigningKey, getPublicKeyHistory, signHexDigest, verifyHexDigestAny } from "../crypto/keys.js";
import { assertOwnerMode } from "../mode/mode.js";
import { writeFileAtomic } from "../utils/fs.js";
import { sha256Hex } from "../utils/hash.js";
import { canonicalize } from "../utils/json.js";
import { prepareProfileVersion, readPreparedProfile } from "./profileVersions.js";
import type { DeploymentProfile } from "../catalog/compiler/types.js";
import { EGRESS_CHANNELS, type DestinationRegistrySnapshot, type DestinationRegistryV1 } from "./types.js";

const MAX_REGISTRY_BYTES = 1_048_576;
const term = z.string().min(1).max(128).regex(/^[A-Za-z0-9][A-Za-z0-9_.:-]*$/);
const terms = z.array(term).min(1).max(128).refine(values => new Set(values).size === values.length);
const declaration = z.string().min(1).max(512).refine(value => value === value.trim() && !/[\r\n\x00]/.test(value));
const safeUrl = (raw: string): boolean => {
  try { const url = new URL(raw); return raw.length <= 4096 && /^https?:\/\//.test(raw) && ["https:", "http:"].includes(url.protocol)
    && !url.username && !url.password && !raw.includes("#") && !raw.split(/[/?#]/, 3)[2]?.includes("@"); } catch { return false; }
};
const validHost = (raw: string): boolean => {
  const host = raw.startsWith("*.") ? raw.slice(2) : raw;
  if (raw !== raw.toLowerCase() || raw.length > 253 || host.endsWith(".")) return false;
  const ip = isIP(host.replace(/^\[|\]$/g, ""));
  if (raw.startsWith("*.")) return !ip && host.includes(".") && /^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(host);
  try { return new URL(`https://${host}`).hostname === host && (ip > 0 || /^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)*[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(host)); } catch { return false; }
};
const validPrefix = (path: string): boolean => {
  try { return path.startsWith("/") && !path.startsWith("//") && path.length <= 2048 && !/[?#\\]/.test(path)
    && !/%(?:2e|2f|5c)/i.test(path) && new URL(path, "https://residency.invalid").pathname === path; } catch { return false; }
};
const profileSchema = z.strictObject({ path: z.string().min(1).max(1024).refine(path => !isAbsolute(path) && !/[\\\x00]/.test(path)
  && !path.split("/").includes("..")), storageUrl: z.string().refine(safeUrl) });
const destinationSchema = z.strictObject({ destinationId: term,
  match: z.strictObject({ hosts: z.array(z.string().refine(validHost)).min(1).max(128), pathPrefixes: z.array(z.string().refine(validPrefix)).min(1).max(128).optional() }),
  channels: z.array(z.enum(EGRESS_CHANNELS)).min(1).max(EGRESS_CHANNELS.length),
  region: z.strictObject({ jurisdiction: term, code: term }).nullable(),
  transferBasis: z.strictObject({ kind: term, reference: declaration, reviewedBy: declaration }).nullable() });
const ruleSchema = z.strictObject({ ruleId: term, controlId: term,
  appliesTo: z.strictObject({ dataClasses: terms, jurisdictions: terms }), allowedJurisdictions: terms, acceptsTransferBasis: z.boolean() });
export const destinationRegistrySchema = z.strictObject({ schemaVersion: z.literal("amc.residency-destinations/v1"), profile: profileSchema.nullable(),
  destinations: z.array(destinationSchema).max(1024), rules: z.array(ruleSchema).max(1024) }).superRefine((registry, context) => {
  for (const [field, ids] of [["destinations", registry.destinations.map(row => row.destinationId)], ["rules", registry.rules.map(row => row.ruleId)]] as const)
    if (new Set(ids).size !== ids.length) context.addIssue({ code: "custom", path: [field], message: "duplicate id" });
});
const signatureSchema = z.strictObject({ digestSha256: z.string().regex(/^[a-f0-9]{64}$/),
  signature: z.string().min(1).max(1024).regex(/^[A-Za-z0-9+/]+={0,2}$/), signedTs: z.number().int().nonnegative().refine(Number.isSafeInteger), signer: z.literal("auditor") });
export const destinationRegistryPath = (workspace: string): string => join(resolve(workspace), ".amc", "residency", "destinations.yaml");
export const destinationRegistrySigPath = (workspace: string): string => `${destinationRegistryPath(workspace)}.sig`;
function readBounded(path: string, max: number): Buffer {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try { const stat = fstatSync(fd); if (!stat.isFile() || stat.size > max) throw new Error("registry_unreadable");
    const bytes = Buffer.alloc(max + 1); let size = 0;
    while (size < bytes.length) { const count = readSync(fd, bytes, size, bytes.length - size, null); if (count === 0) break; size += count; }
    if (size > max) throw new Error("registry_unreadable"); return bytes.subarray(0, size);
  } finally { closeSync(fd); }
}
const present = (path: string): boolean => { try { lstatSync(path); return true; } catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return false; throw error; } };
function freeze<T>(value: T): T {
  if (value && typeof value === "object") { for (const item of Object.values(value)) freeze(item); Object.freeze(value); }
  return value;
}
function parse(bytes: Buffer): DestinationRegistryV1 {
  return freeze(destinationRegistrySchema.parse(YAML.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes), { maxAliasCount: 0, uniqueKeys: true })));
}
function originalProfile(workspace: string, registry: DestinationRegistryV1) {
  if (!registry.profile) throw new Error("profile_unverifiable");
  try {
    const root = realpathSync(resolve(workspace)), path = realpathSync(resolve(root, registry.profile.path)), within = relative(root, path);
    if (within === ".." || within.startsWith(`..${process.platform === "win32" ? "\\" : "/"}`) || isAbsolute(within)) throw new Error();
    const bytes = readBounded(path, MAX_REGISTRY_BYTES);
    const profile = parseDeploymentProfile(YAML.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes), { maxAliasCount: 0, uniqueKeys: true }));
    return { profile, digest: sha256Hex(canonicalize(profile)) };
  } catch { throw new Error("profile_unverifiable"); }
}

/** A staged revision is usable only for an exact plan pin and the unchanged signed settings and original profile. */
export function loadPinnedDeploymentProfile(workspace: string, registry: DestinationRegistryV1, expectedSha256: string) {
  if (!/^[a-f0-9]{64}$/.test(expectedSha256)) throw new Error("profile_unverifiable");
  const base = originalProfile(workspace, registry);
  if (base.digest === expectedSha256) return base.profile;
  try { return readPreparedProfile(workspace, registry, base.digest, expectedSha256); }
  catch { throw new Error("profile_unverifiable"); }
}

export function prepareStorageProfile(workspace: string, snapshot: Extract<DestinationRegistrySnapshot, { state: "verified" }>,
  profile: DeploymentProfile, assertCurrent: () => void) {
  const { registry, digestSha256 } = snapshot;
  const base = originalProfile(workspace, registry);
  const check = () => {
    assertCurrent();
    const live = loadDestinationRegistrySnapshot(workspace);
    if (live.state !== "verified" || live.digestSha256 !== digestSha256 || originalProfile(workspace, registry).digest !== base.digest) {
      throw new Error("The original storage settings changed during review");
    }
  };
  prepareProfileVersion(workspace, registry, base.digest, profile, check);
}
export function loadPinnedResidencyProfile(workspace: string, registry: DestinationRegistryV1, expectedSha256: string) {
  const profile = loadPinnedDeploymentProfile(workspace, registry, expectedSha256);
  return freeze({ dataClasses: profile.dataClasses.value, jurisdictions: profile.jurisdictions.value, storageUrl: registry.profile!.storageUrl,
    tenantId: profile.deployment.tenantId, workspaceId: profile.deployment.workspaceId });
}
/** Verifies and parses one bounded byte snapshot. A present broken registry never becomes a missing registry. */
export function loadDestinationRegistrySnapshot(workspace: string): DestinationRegistrySnapshot {
  const path = destinationRegistryPath(workspace), sigPath = destinationRegistrySigPath(workspace);
  let bytes: Buffer;
  try {
    if (!present(path)) return freeze(present(sigPath) ? { state: "invalid", reason: "registry_unreadable" } : { state: "missing" });
    bytes = readBounded(path, MAX_REGISTRY_BYTES);
    if (!present(sigPath)) return freeze({ state: "invalid", reason: "signature_missing" });
  } catch { return freeze({ state: "invalid", reason: "registry_unreadable" }); }
  const digestSha256 = sha256Hex(bytes);
  try {
    const signature = signatureSchema.parse(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(readBounded(sigPath, 16_384))));
    if (signature.digestSha256 !== digestSha256 || !verifyHexDigestAny(digestSha256, signature.signature, getPublicKeyHistory(workspace, "auditor"))) return freeze({ state: "invalid", reason: "signature_invalid" });
  } catch { return freeze({ state: "invalid", reason: "signature_invalid" }); }
  try { return freeze({ state: "verified", digestSha256, registry: parse(bytes) }); }
  catch { return freeze({ state: "invalid", reason: "schema_invalid" }); }
}
/** Owner signing endorses registry bytes, not the truth or legal sufficiency of their declarations. */
export function signDestinationRegistry(workspace: string): string {
  assertOwnerMode(workspace, "residency init");
  const bytes = readBounded(destinationRegistryPath(workspace), MAX_REGISTRY_BYTES); parse(bytes);
  const digestSha256 = sha256Hex(bytes), path = destinationRegistrySigPath(workspace);
  writeFileAtomic(path, JSON.stringify({ digestSha256, signature: signHexDigest(digestSha256, getSigningKey(workspace, "config-signature")),
    signedTs: Date.now(), signer: "auditor" }), 0o600);
  return path;
}
export function initDestinationRegistry(workspace: string, registry: DestinationRegistryV1): { path: string; sigPath: string } {
  assertOwnerMode(workspace, "residency init");
  const parsed = destinationRegistrySchema.parse(registry), path = destinationRegistryPath(workspace), bytes = YAML.stringify(parsed);
  if (Buffer.byteLength(bytes) > MAX_REGISTRY_BYTES) throw new Error("registry_unreadable");
  getSigningKey(workspace, "config-signature"); // closed keys stop here: a list without its signature refuses every session of the folder
  writeFileAtomic(path, bytes, 0o600); return { path, sigPath: signDestinationRegistry(workspace) };
}

/**
 * First-use local setup only. Publish private files without replacing an
 * operator's registry, profile or signature, including a concurrent creation.
 * The signature covers the prepared bytes, never bytes re-read from a path.
 */
export function createLocalRegistry(workspace: string, registry: DestinationRegistryV1, profile: Uint8Array,
  assertCurrent: () => void): void {
  assertOwnerMode(workspace, "residency init");
  const parsed = destinationRegistrySchema.parse(registry);
  if (!parsed.profile || !/^\.amc\/residency\/a4-[0-9a-f]{64}\.json$/.test(parsed.profile.path) ||
    profile.byteLength > MAX_REGISTRY_BYTES) throw new Error("Invalid local deployment profile");
  const bytes = Buffer.from(YAML.stringify(parsed));
  if (bytes.length > MAX_REGISTRY_BYTES) throw new Error("Registry too large");
  const digestSha256 = sha256Hex(bytes);
  const authority = captureConfigSignatureAuthority(workspace, assertCurrent);
  const signature = signHexDigest(digestSha256, getSigningKey(workspace, "config-signature"));
  const seal = JSON.stringify({ digestSha256, signature, signedTs: Date.now(), signer: "auditor" });
  const location = parsed.profile.path;
  withConfigSignaturePairLock(workspace, () => {
    authority.assertCurrent();
    if (loadDestinationRegistrySnapshot(workspace).state !== "missing") throw new Error("Registry already present");
    const existing = readContainedOrNull(workspace, location, MAX_REGISTRY_BYTES);
    if (existing === null) writeContained(workspace, location, Buffer.from(profile), 0o600, "create");
    else if (!existing.equals(profile)) throw new Error("Profile changed");
    authority.assertCurrent();
    writeContained(workspace, ".amc/residency/destinations.yaml", bytes, 0o600, "create");
    writeContained(workspace, ".amc/residency/destinations.yaml.sig", seal, 0o600, "create");
    const published = loadDestinationRegistrySnapshot(workspace);
    if (published.state !== "verified" || published.digestSha256 !== digestSha256) throw new Error("Local registry could not be verified");
  });
}

/** Sign only the prepared replacement. A concurrent owner cannot replace the settings the person reviewed. */
export function replaceAiRegistry(workspace: string, expected: string, registry: DestinationRegistryV1,
  active: string | null, current: () => void, record: (digest: string) => void): void {
  assertOwnerMode(workspace, "residency init");
  const before = loadDestinationRegistrySnapshot(workspace);
  if (before.state !== "verified" || before.digestSha256 !== expected) throw new Error("Registry changed");
  const next = destinationRegistrySchema.parse(registry);
  const base = originalProfile(workspace, before.registry);
  const check = () => {
    current();
    const live = loadDestinationRegistrySnapshot(workspace);
    if (live.state !== "verified" || live.digestSha256 !== expected || originalProfile(workspace, live.registry).digest !== base.digest)
      throw new Error("Registry changed");
  };
  // A revision is signed for one registry. Carry forward only the exact already-active profile.
  if (active && active !== base.digest) {
    const profile = loadPinnedDeploymentProfile(workspace, before.registry, active);
    prepareProfileVersion(workspace, next, base.digest, profile, check);
  }
  const bytes = Buffer.from(YAML.stringify(next));
  if (bytes.length > MAX_REGISTRY_BYTES) throw new Error("Registry too large");
  const digestSha256 = sha256Hex(bytes);
  const authority = captureConfigSignatureAuthority(workspace, current);
  const signature = signHexDigest(digestSha256, getSigningKey(workspace, "config-signature"));
  const seal = JSON.stringify({ digestSha256, signature, signedTs: Date.now(), signer: "auditor" });
  withConfigSignaturePairLock(workspace, () => {
    const verify = (digest: string) => {
      const live = loadDestinationRegistrySnapshot(workspace);
      if (live.state !== "verified" || live.digestSha256 !== digest) throw new Error("Registry changed");
    };
    authority.assertCurrent();
    check();
    record(digestSha256);
    authority.assertCurrent();
    check();
    writeContained(workspace, ".amc/residency/destinations.yaml", bytes, 0o600);
    writeContained(workspace, ".amc/residency/destinations.yaml.sig", seal, 0o600);
    verify(digestSha256);
    if (active) loadPinnedDeploymentProfile(workspace, next, active);
  });
}
