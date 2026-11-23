/**
 * HP-22: the organisation floor. A signed policy an administrator installs in a root-owned system folder, above every
 * workspace. A workspace verifies its own config against its own keys, so a person or agent who makes a new workspace
 * can sign anything into it; this file is the one place a floor comes from that the workspace does not hold.
 *
 * The folder's authority is file ownership (root only, never writable by group or others, no symbolic links), checked
 * on every read. The policy is also signed by a key the root-owned pin names, so it can travel through ordinary
 * channels and be checked before it is installed (`amc managed verify`), and its signers go into the evidence.
 *
 * Loading gives one of three states: `none` (no folder: today's behaviour, unchanged), `active`, or `refused` (the
 * folder is there but cannot be trusted or read; actions are blocked until it is fixed, reading still works).
 */
import { closeSync, constants, fstatSync, lstatSync, openSync, realpathSync } from "node:fs";
import { dirname, join } from "node:path";
import { createPublicKey, sign } from "node:crypto";
import { z } from "zod";
import { isoTimeSchema } from "../contracts/v1/common.js";
import { verifyWithKey } from "../keys/algorithmPolicy.js";
import { rootOwnedDirectories } from "../sandbox/rootOwnedPath.js";
import { boundedRead } from "../standard/externalEvidenceFiles.js";
import { ed25519KeyId, parseTrustJson } from "../trust/trustList.js";
import { ACTION_CLASSES } from "../governor/actionCatalog.js";
import { sha256Hex } from "../utils/hash.js";
import { canonicalize, isCanonicalSignatureBase64 } from "../utils/json.js";
import { MANAGED_DIR, trustedOwner, writableByThisProcess } from "./managedPaths.js";

export const MANAGED_POLICY_FILE = "managed-policy.json";
export const MANAGED_ROOTS_FILE = "managed-roots.json";
export const MANAGED_POLICY_VERSION = 1;
const MAX_BYTES = 1024 * 1024;
const DOMAIN_TAG = "AMC_MANAGED_POLICY_V1";
/** How far ahead of this machine's clock an issue time may be. Expiry has no tolerance. */
export const MANAGED_CLOCK_SKEW_MS = 300_000;

const keyIdSchema = z.string().regex(/^[0-9a-f]{64}$/, "must be 64 lowercase hex");
const classSchema = z.enum(ACTION_CLASSES as [string, ...string[]]);
/** A native tool name, `mcp:<serverId>/<name>`, or `toolhub:<name>` for any other declared tool. */
const toolKeySchema = z.string().min(1).max(512).regex(/^[A-Za-z0-9_.:/@-]+$/);
const originSchema = z.string().max(512).refine(value => {
  try { return new URL(value).origin === value; } catch { return false; }
}, "must be an origin such as https://api.anthropic.com (scheme, host, optional port; no path)");

export const managedFloorSchema = z.strictObject({
  tools: z.strictObject({
    deny: z.array(toolKeySchema).max(512).optional(),
    allowOnly: z.array(toolKeySchema).max(512).optional(),
    shellEgress: z.boolean().optional()
  }).optional(),
  execute: z.strictObject({ denyClasses: z.array(classSchema).max(16).optional() }).optional(),
  approvals: z.strictObject({ requiredClasses: z.array(classSchema).max(16).optional() }).optional(),
  models: z.strictObject({
    allow: z.array(z.strictObject({
      provider: z.string().min(1).max(128),
      origins: z.array(originSchema).min(1).max(32),
      models: z.array(z.string().min(1).max(256)).min(1).max(128)
    })).max(64)
  }).optional(),
  shell: z.strictObject({ allowUnconfined: z.boolean() }).optional(),
  signing: z.strictObject({ required: z.boolean() }).optional(),
  folderTrust: z.strictObject({ requirePersonConsent: z.boolean() }).optional()
});

export const managedPolicySchema = z.strictObject({
  type: z.literal("amc.managed-policy"),
  version: z.literal(MANAGED_POLICY_VERSION),
  policyId: z.string().regex(/^[a-z0-9][a-z0-9._-]{0,63}$/),
  sequence: z.number().int().positive().safe(),
  issuedAt: isoTimeSchema,
  expiresAt: isoTimeSchema.optional(),
  floor: managedFloorSchema
});

const envelopeSchema = z.strictObject({
  policy: z.unknown(),
  signatures: z.array(z.strictObject({
    keyId: keyIdSchema,
    publicKeyPem: z.string().min(1).max(4096),
    signature: z.string().refine(isCanonicalSignatureBase64, "signature must be canonical base64 of 64 bytes")
  })).min(1).max(64).refine(rows => new Set(rows.map(row => row.keyId)).size === rows.length, "one signature per key")
});

export const managedRootsSchema = z.strictObject({
  type: z.literal("amc.managed-roots"),
  version: z.literal(1),
  roots: z.array(keyIdSchema).min(1).max(64).refine(roots => new Set(roots).size === roots.length, "duplicate root"),
  threshold: z.number().int().positive().max(64)
}).refine(pin => pin.threshold <= pin.roots.length, "threshold cannot exceed the number of roots");

export type ManagedFloor = z.infer<typeof managedFloorSchema>;
export type ManagedPolicy = z.infer<typeof managedPolicySchema>;
export type ManagedRoots = z.infer<typeof managedRootsSchema>;
export type ManagedEnvelope = z.infer<typeof envelopeSchema>;

export type ManagedState =
  | { readonly state: "none" }
  | { readonly state: "active"; readonly policy: ManagedPolicy; readonly envelopeSha256: string; readonly signerKeyIds: readonly string[]; readonly path: string }
  | { readonly state: "refused"; readonly reason: string };

class ManagedRefusal extends Error {}

function strict<T>(schema: z.ZodType<T>, value: unknown, what: string): T {
  const parsed = schema.safeParse(value);
  if (parsed.success) return parsed.data;
  const first = parsed.error.issues[0];
  throw new ManagedRefusal(`${what}: ${first ? `${first.path.join(".") || "(root)"} ${first.message}` : "invalid"}`);
}

/** The bytes each organisation key signs: a tag, a zero byte, and the SHA-256 of the canonical policy. */
export function managedSigningBytes(policy: ManagedPolicy): Buffer {
  return Buffer.concat([Buffer.from(DOMAIN_TAG, "ascii"), Buffer.from([0]), Buffer.from(sha256Hex(canonicalize(policy)), "hex")]);
}

/** Sign a policy with one organisation Ed25519 key; add a second key's row with `addTo` for a rotation. */
export function signManagedPolicy(policy: unknown, privateKeyPem: string, addTo?: ManagedEnvelope): ManagedEnvelope {
  const parsed = parseManagedPolicy(policy);
  const publicKeyPem = createPublicPem(privateKeyPem);
  const keyId = ed25519KeyId(publicKeyPem);
  if (keyId === null) throw new Error("the organisation key must be an Ed25519 private key (PEM)");
  const row = { keyId, publicKeyPem, signature: sign(null, managedSigningBytes(parsed), privateKeyPem).toString("base64") };
  if (addTo !== undefined && canonicalize(parseManagedPolicy(addTo.policy)) !== canonicalize(parsed)) throw new Error("the envelope signs a different policy");
  return { policy: parsed, signatures: [...(addTo?.signatures ?? []).filter(existing => existing.keyId !== keyId), row] };
}

function createPublicPem(privateKeyPem: string): string {
  return createPublicKey(privateKeyPem).export({ format: "pem", type: "spki" }).toString();
}

/** The policy under a strict schema; a newer version names the update the person needs. */
export function parseManagedPolicy(value: unknown): ManagedPolicy {
  const version = (value as { version?: unknown } | null)?.version;
  if (typeof version === "number" && version > MANAGED_POLICY_VERSION) {
    throw new ManagedRefusal(`this AMC build is older than the organisation policy (version ${version}); update AMC`);
  }
  return strict(managedPolicySchema, value, "organisation policy");
}

/**
 * The policy when every signature row verifies under the Ed25519 key it names, at least `threshold` of them are pinned
 * roots, it has not expired, and it was not issued more than five minutes in the future. Throws the reason otherwise.
 */
export function verifyManagedEnvelope(value: unknown, pin: ManagedRoots, now: Date): { readonly policy: ManagedPolicy; readonly signerKeyIds: string[] } {
  const envelope = strict(envelopeSchema, value, "organisation policy file");
  const policy = parseManagedPolicy(envelope.policy);
  const bytes = managedSigningBytes(policy);
  const bad = envelope.signatures.find(row => ed25519KeyId(row.publicKeyPem) !== row.keyId || !verifyWithKey(bytes, row.publicKeyPem, Buffer.from(row.signature, "base64")));
  if (bad) throw new ManagedRefusal(`the organisation policy carries a signature by ${bad.keyId} that does not verify`);
  const signerKeyIds = envelope.signatures.map(row => row.keyId).filter(keyId => pin.roots.includes(keyId));
  if (signerKeyIds.length < pin.threshold) {
    throw new ManagedRefusal(`the organisation policy has ${signerKeyIds.length} valid signature(s) by pinned keys; ${pin.threshold} required (pinned: ${pin.roots.join(", ")})`);
  }
  if (policy.expiresAt !== undefined && now.getTime() >= Date.parse(policy.expiresAt)) {
    throw new ManagedRefusal(`the organisation policy "${policy.policyId}" expired at ${policy.expiresAt}; ask your administrator for a fresh one`);
  }
  if (Date.parse(policy.issuedAt) - now.getTime() > MANAGED_CLOCK_SKEW_MS) {
    throw new ManagedRefusal(`the organisation policy "${policy.policyId}" is not valid until ${policy.issuedAt}; check this machine's clock`);
  }
  return { policy, signerKeyIds };
}

export function parseManagedRoots(value: unknown): ManagedRoots {
  return strict(managedRootsSchema, value, "organisation key pin");
}

/** One file in the folder: null when absent; refused when it is a link, not root's, or writable by anyone else. */
function readRootOwnedFile(path: string): Buffer | null {
  let fd: number;
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT") return null;
    throw new ManagedRefusal(code === "ELOOP" ? `${path} is a symbolic link; it must be a plain file owned by root`
      : `${path} cannot be read (${code ?? String(error)})`);
  }
  try {
    const info = fstatSync(fd);
    if (!info.isFile() || !trustedOwner(info.uid) || (info.mode & 0o022) !== 0 || writableByThisProcess(path)) {
      throw new ManagedRefusal(`${path} must be a plain file owned by root and not writable by group, others or this user (sudo install -o root -m 0644)`);
    }
    return boundedRead(fd, MAX_BYTES);
  } finally {
    closeSync(fd);
  }
}

/**
 * Whether the folder is absent: true only when looking it up says "no such file" and every folder above it that is
 * missing is missing for the same reason, so a folder hidden by a permission error never reads as "no floor".
 */
function folderAbsent(dir: string): boolean {
  for (let current = dir; ; current = dirname(current)) {
    try {
      const info = lstatSync(current);
      if (current === dir) return false;
      if (!info.isDirectory()) throw new ManagedRefusal(`${current} is not a folder, so the organisation folder ${dir} cannot be checked`);
      return true;
    } catch (error) {
      if (error instanceof ManagedRefusal) throw error;
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== "ENOENT") throw new ManagedRefusal(`the organisation folder ${dir} cannot be checked (${current}: ${code ?? String(error)})`);
      if (current === dirname(current)) return true;
    }
  }
}

function checkFolder(dir: string): void {
  const info = lstatSync(dir);
  if (info.isSymbolicLink() || !info.isDirectory()) throw new ManagedRefusal(`${dir} must be a real folder owned by root, not a symbolic link`);
  if (!rootOwnedDirectories(realpathSync(dir), trustedOwner) || writableByThisProcess(dir)) {
    throw new ManagedRefusal(`${dir} and every folder above it must be owned by root and not writable by group, others or this user`);
  }
}

function loadFrom(dir: string, now: Date): ManagedState {
  if (folderAbsent(dir)) return { state: "none" };
  checkFolder(dir);
  const pinPath = join(dir, MANAGED_ROOTS_FILE), policyPath = join(dir, MANAGED_POLICY_FILE);
  const pinBytes = readRootOwnedFile(pinPath), policyBytes = readRootOwnedFile(policyPath);
  if (pinBytes === null && policyBytes === null) return { state: "none" };
  if (policyBytes === null) throw new ManagedRefusal(`the key pin ${pinPath} names an organisation policy that is not installed (${policyPath})`);
  if (pinBytes === null) throw new ManagedRefusal(`an organisation policy is installed at ${policyPath} but its key pin ${pinPath} is missing`);
  const pin = parseManagedRoots(parseJson(pinBytes, pinPath));
  const { policy, signerKeyIds } = verifyManagedEnvelope(parseJson(policyBytes, policyPath), pin, now);
  return { state: "active", policy, envelopeSha256: sha256Hex(policyBytes), signerKeyIds, path: policyPath };
}

function parseJson(bytes: Buffer, path: string): unknown {
  try { return parseTrustJson(bytes, path); }
  catch (error) { throw new ManagedRefusal(error instanceof Error ? error.message.replace(/^TRUST_LIST_INVALID: /, "") : String(error)); }
}

/** Read the organisation floor now. Never throws: anything that cannot be trusted is the `refused` state. */
export function loadManagedState(now: Date = new Date()): ManagedState {
  const dir = MANAGED_DIR;
  if (dir === null) return { state: "none" };
  try {
    return loadFrom(dir, now);
  } catch (error) {
    return { state: "refused", reason: error instanceof ManagedRefusal ? error.message : `the organisation folder ${dir} cannot be read: ${error instanceof Error ? error.message : String(error)}` };
  }
}
