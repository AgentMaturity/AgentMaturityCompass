import { sign, type KeyObject } from "node:crypto";
import { verifyWithKey } from "../keys/algorithmPolicy.js";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { AntiRollbackError, checkHighWater, keyHistoryMarkKey, nextKeyHistoryRevision, recordHighWater } from "../keys/highWater.js";
import { logHistoryRevisions } from "../keys/anchors.js";
import { assertBoundPublicKey, assertNoPendingKeyset } from "../keys/keyset.js";
import { getSigningKey } from "../keys/signingKeys.js";
import { isLocalPurpose, ROLE_PRIMARY_PURPOSE, type LocalPurpose } from "../vault/vaultPayload.js";
import { ensureDir, pathExists, writeFileAtomic } from "../utils/fs.js";
import { isSha256HexDigest, sha256Hex } from "../utils/hash.js";
import { inCheckPass } from "../utils/checkPass.js";
export { isSha256HexDigest } from "../utils/hash.js";
import { canonicalize } from "../utils/json.js";
import { ensureVaultAndPublicKeys, getVaultPrivateKeyPem, vaultPaths } from "../vault/vault.js";

/** P1-08: signing call sites take their key per purpose; re-exported here so callers keep one import. */
export { getSigningKey, getSigningPublicKeyPem } from "../keys/signingKeys.js";
import {
  buildKeyHistoryEntry
} from "./keyHistoryChain.js";
import { publicKeyFromPrivate, sealKeyHistory, validHistoryEntry, verifyKeyHistoryEnvelope, type KeyHistoryEnvelope, type KeyHistoryRole, type KeyHistorySubject } from "./keyHistoryEnvelope.js";

/** Refuses an authenticated history older than the revision this machine accepted (ROLLBACK_DETECTED) or forked from it. */
function checkKeyHistoryMark(workspace: string, subject: KeyHistorySubject, envelope: KeyHistoryEnvelope): void {
  checkHighWater(keyHistoryMarkKey(workspace, subject), envelope.revision, sha256Hex(canonicalize(envelope)));
}

function recordKeyHistoryMark(workspace: string, subject: KeyHistorySubject, envelope: KeyHistoryEnvelope): void {
  recordHighWater(keyHistoryMarkKey(workspace, subject), envelope.revision, sha256Hex(canonicalize(envelope)));
}

/** Admission verification is independent of an unlocked vault. */
export function verifyKeyHistoryChain(
  workspace: string,
  kind: KeyHistoryRole
): { ok: boolean; brokenAtIndex: number | null; legacyEntries: number; reason: string | null } {
  const file = historyPath(workspace, kind);
  if (!pathExists(file)) return { ok: false, brokenAtIndex: null, legacyEntries: 0, reason: "history admission envelope is missing" };
  try {
    const value: unknown = JSON.parse(readFileSync(file, "utf8"));
    const result = verifyKeyHistoryEnvelope(value, kind, getPublicKeyPem(workspace, kind));
    if (result.envelope) checkKeyHistoryMark(workspace, kind, result.envelope);
    return { ok: result.valid, brokenAtIndex: result.valid ? null : 0, legacyEntries: Array.isArray(value) ? value.length : 0, reason: result.reason };
  } catch (error) {
    if (error instanceof AntiRollbackError) return { ok: false, brokenAtIndex: 0, legacyEntries: 0, reason: error.message };
    return { ok: false, brokenAtIndex: 0, legacyEntries: 0, reason: "history or current key could not be read" };
  }
}

function keyDir(workspace: string): string {
  return join(workspace, ".amc", "keys");
}

function historyPath(workspace: string, kind: "monitor" | "auditor" | "lease" | "session"): string {
  return join(keyDir(workspace), `${kind}_history.json`);
}

function publicPath(workspace: string, kind: "monitor" | "auditor" | "lease" | "session"): string {
  return join(keyDir(workspace), `${kind}_ed25519.pub`);
}

/** The history, when its envelope verifies under the current key and is not older than this machine accepted. */
export const getAuthenticatedKeyHistory = inCheckPass(function getAuthenticatedKeyHistory(workspace: string, kind: KeyHistoryRole): KeyHistoryEnvelope | null {
  try {
    const value: unknown = JSON.parse(readFileSync(historyPath(workspace, kind), "utf8"));
    const envelope = verifyKeyHistoryEnvelope(value, kind, getPublicKeyPem(workspace, kind)).envelope;
    if (envelope) checkKeyHistoryMark(workspace, kind, envelope);
    return envelope;
  } catch {
    return null;
  }
});

export function addPublicKeyToHistory(
  workspace: string,
  kind: KeyHistoryRole,
  publicPem: string,
  source: "local" | "notary" | "imported" = "local",
  /** false only where the transparency seal's signer is the key being admitted (enabling notary trust). */
  opts: { logRevision?: boolean } = {}
): void {
  if (process.env.AMC_NO_SIGN === "1") throw new Error("Key admission is unavailable in no-sign mode");
  const current = getPublicKeyPem(workspace, kind);
  const privateKey = getVaultPrivateKeyPem(workspace, kind);
  if (publicKeyFromPrivate(privateKey) !== current) {
    throw new Error("Key admission requires the active vault role key; no-sign or mismatched keys cannot authorize history");
  }
  const prior = getAuthenticatedKeyHistory(workspace, kind);
  if (!prior) throw new Error(`${kind} key history is not authenticated; explicitly migrate reviewed history before admitting keys`);
  if (prior.entries.some((entry) => entry.publicKeyPem === publicPem)) return;
  const next = [...prior.entries, buildKeyHistoryEntry(publicPem, prior.entries, source)];
  const envelope = sealKeyHistory(kind, next, privateKey, prior.revision + 1);
  writeFileAtomic(historyPath(workspace, kind), JSON.stringify(envelope, null, 2), 0o600);
  recordKeyHistoryMark(workspace, kind, envelope);
  if (opts.logRevision !== false) logHistoryRevisions(workspace, [{ subject: kind, envelope }]);
  if (source !== "local") console.warn(`[amc] Explicit ${source} admission expanded the ${kind} signing role (${next[next.length - 1]!.fingerprint}).`);
}

/** Explicit recovery of reviewed legacy keys; a hash binds approval to exact bytes. */
export function migratePublicKeyHistory(params: {
  workspace: string;
  kind: KeyHistoryRole;
  expectedSha256: string;
  approvedFingerprints: readonly string[];
}): { path: string; backupPath: string; admittedFingerprints: string[] } {
  if (process.env.AMC_NO_SIGN === "1") throw new Error("History migration is unavailable in no-sign mode");
  const file = historyPath(params.workspace, params.kind);
  const original = readFileSync(file, "utf8");
  const digest = sha256Hex(Buffer.from(original, "utf8"));
  if (digest !== params.expectedSha256) throw new Error("History changed since review; expected SHA-256 does not match");
  const current = getPublicKeyPem(params.workspace, params.kind);
  const privateKey = getVaultPrivateKeyPem(params.workspace, params.kind);
  if (publicKeyFromPrivate(privateKey) !== current) throw new Error("Migration requires the active vault role key");
  if (getAuthenticatedKeyHistory(params.workspace, params.kind)) throw new Error("History is already authenticated; migration is for untrusted legacy or damaged history only");
  let candidates: unknown[] = [];
  try {
    const parsed: unknown = JSON.parse(original);
    if (Array.isArray(parsed)) candidates = parsed;
    else if (parsed && typeof parsed === "object" && "entries" in parsed && Array.isArray(parsed.entries)) candidates = parsed.entries;
  } catch { /* explicit current-only reset may discard malformed bytes */ }
  if (candidates.length > 10000) throw new Error("History exceeds migration entry limit");
  const entries = [buildKeyHistoryEntry(current, [])];
  for (const fingerprint of new Set(params.approvedFingerprints)) {
    if (!/^[a-f0-9]{64}$/.test(fingerprint)) throw new Error("Approved fingerprints must be exact lowercase SHA-256 values");
    if (fingerprint === entries[0]!.fingerprint) continue;
    const matching = candidates.filter((entry) => validHistoryEntry(entry) && entry.fingerprint === fingerprint);
    if (matching.length !== 1 || !validHistoryEntry(matching[0])) throw new Error(`Approved fingerprint is missing, invalid or duplicated: ${fingerprint}`);
    entries.push(buildKeyHistoryEntry(matching[0].publicKeyPem, entries, "imported"));
  }
  // A reviewed migration starts a new history above any revision this machine accepted.
  const envelope = sealKeyHistory(params.kind, entries, privateKey, nextKeyHistoryRevision(params.workspace, params.kind));
  const backupPath = `${file}.untrusted-${digest}`;
  writeFileAtomic(backupPath, original, 0o600);
  writeFileAtomic(file, JSON.stringify(envelope, null, 2), 0o600);
  recordKeyHistoryMark(params.workspace, params.kind, envelope);
  logHistoryRevisions(params.workspace, [{ subject: params.kind, envelope }]);
  return { path: file, backupPath, admittedFingerprints: entries.map((entry) => entry.fingerprint) };
}


export function ensureSigningKeys(workspace: string): void {
  ensureDir(keyDir(workspace));
  ensureVaultAndPublicKeys(workspace);
}

/**
 * A role's private key (key modules only), or, given a local purpose, that purpose's key exactly as getSigningKey
 * resolves it, so a fail-early probe can check the very key its later signer uses.
 */
export function getPrivateKeyPem(workspace: string, kind: "monitor" | "auditor" | "lease" | "session" | "verifier" | LocalPurpose): string {
  if (kind === "verifier") throw new Error("A reply verifier keeps its one-use private key in its own process.");
  if (isLocalPurpose(kind)) {
    // The probe form must fail closed: never an ephemeral no-sign key where the caller is about to need a real signer.
    if (process.env.AMC_NO_SIGN === "1") throw new Error(`no-sign mode holds no ${kind} signing key`);
    return getSigningKey(workspace, kind);
  }
  return getVaultPrivateKeyPem(workspace, kind);
}

/** The role's current public key; refused while a key change is pending (P1-08 key set). */
export function getPublicKeyPem(workspace: string, kind: "monitor" | "auditor" | "lease" | "session" | "verifier"): string {
  if (kind === "verifier") throw new Error("Read a verifier key from its signed reservation.");
  assertNoPendingKeyset(workspace);
  const p = publicPath(workspace, kind);
  if (!pathExists(p)) {
    throw new Error(`Missing public key: ${p}`);
  }
  const pem = readFileSync(p, "utf8");
  // P1-08: a role's file names its primary purpose's key, which the mark-bound key set names.
  assertBoundPublicKey(workspace, ROLE_PRIMARY_PURPOSE[kind], pem);
  return pem;
}

export const getPublicKeyHistory = inCheckPass(function getPublicKeyHistory(workspace: string, kind: KeyHistoryRole): string[] {
  const current = getPublicKeyPem(workspace, kind);
  const history = getAuthenticatedKeyHistory(workspace, kind);
  return [...new Set([...(history?.entries.map((entry) => entry.publicKeyPem) ?? []), current])];
});

export function assertSha256HexDigest(value: string): void {
  if (!isSha256HexDigest(value)) throw new Error("Signing requires exactly 64 lowercase hexadecimal SHA-256 characters");
}

export function signHexDigest(digestHex: string, privateKeyPem: string): string {
  assertSha256HexDigest(digestHex);
  const signature = sign(null, Buffer.from(digestHex, "hex"), privateKeyPem);
  return signature.toString("base64");
}

/**
 * Signs a hex digest with an already-parsed private key.
 *
 * `sign(null, data, pem)` re-parses the PEM into a key object on every call.
 * A caller that signs in a hot loop — the ledger, once per appended event —
 * pays that parse each time for a key that never changes. Passing a KeyObject
 * it parsed once (via crypto.createPrivateKey) avoids the re-parse; the produced
 * signature is byte-identical to signHexDigest's, so verification is unaffected.
 */
export function signHexDigestWith(privateKey: KeyObject, digestHex: string): string {
  assertSha256HexDigest(digestHex);
  const signature = sign(null, Buffer.from(digestHex, "hex"), privateKey);
  return signature.toString("base64");
}

/** Ed25519, or ECDSA P-256 in IEEE P1363 (P2-08 algorithm policy); a DER-encoded ECDSA signature never verifies. */
export function verifyHexDigest(digestHex: string, signatureB64: string, publicKeyPem: string): boolean {
  if (!isSha256HexDigest(digestHex)) return false;
  return verifyWithKey(Buffer.from(digestHex, "hex"), publicKeyPem, Buffer.from(signatureB64, "base64"));
}

export function verifyHexDigestAny(digestHex: string, signatureB64: string, publicKeys: string[]): boolean {
  return publicKeys.some((pub) => verifyHexDigest(digestHex, signatureB64, pub));
}

export function keyPaths(workspace: string): {
  vaultFile: string;
  vaultMeta: string;
  monitorPublic: string;
  auditorPublic: string;
  leasePublic: string;
  sessionPublic: string;
} {
  const paths = vaultPaths(workspace);
  return {
    vaultFile: paths.vaultFile,
    vaultMeta: paths.metaFile,
    monitorPublic: paths.monitorPublic,
    auditorPublic: paths.auditorPublic,
    leasePublic: paths.leasePublic,
    sessionPublic: paths.sessionPublic
  };
}
