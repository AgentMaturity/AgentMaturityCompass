import { toBase32 } from "../../utils/base32.js";
import { randomBytes } from "node:crypto";
import { AsyncLocalStorage } from "node:async_hooks";
import { readFileSync, readdirSync } from "node:fs";
import { basename, join, relative } from "node:path";
import { z } from "zod";
import { loadOpsPolicy } from "../../ops/policy.js";
import { pathExists, readUtf8, writeFileAtomic } from "../../utils/fs.js";
import { readContained } from "../../utils/containedFs.js";
import { containedPath, isWithin } from "../../utils/pathSafety.js";
import { sha256Hex } from "../../utils/hash.js";
import { lastBlobIndexHash, publishDefaultBlob, unsignedBlobIndex } from "./blobIndexTail.js";
import { prepareBlobReferences } from "./blobIndexContinuity.js";
import { blobMagicV1, decodeBlobV1, decryptBlobV1, encodeBlobV1, encryptBlobV1 } from "./blobEncryptor.js";
import { blobV1Dir, ensureBlobKey, readBlobKeyMaterial, blobsRoot } from "./blobKeys.js";
import { parseBlobIndex, blobIndexSignatureSchema, type BlobIndexRow } from "./blobSchema.js";
import { getSigningKey, getPublicKeyHistory, verifyHexDigestAny } from "../../crypto/keys.js";
import { blobRowHash, readBlobAuthorityState, snapshotBlobIndex, verifyBlobAuthorityIndex, admitBlobAuthorityIndex, withBlobIndexLock } from "../../keys/blobIndexState.js";
import { prepareBlobAppend, finishBlobAppend, BlobPublicationIncompleteError } from "./blobIndexPublication.js";
import { loadTrustContext, type TrustContext } from "../../trust/trustContext.js";
import { publicKeyFromPrivate } from "../../crypto/keyHistoryEnvelope.js";
import { assertVaultMaySign, assertSigningKeyUsable } from "../../keys/signingKeys.js";
import { vaultStatus } from "../../vault/vault.js";
import { inCheckPass } from "../../utils/checkPass.js";
import { pinProtectedLedger, protectedLedgerEnabled } from "../../ledger/encryption/protectedProfile.js";
import { assertStorageAdmission } from "../../residency/checkEgress.js";
import { isLegacyLedgerBlob, readSealedLegacyBlob, sealedLegacyBlobMetadata } from "../../ledger/encryption/legacyBlob.js";

const blobIdRegex = /^blob_[a-z2-7]{26}$/;
const blobEnvelopeOverhead = blobMagicV1().length + 4 + 12 + 32 + 32 + 4 + 16;
const containedReadLimit = new AsyncLocalStorage<number>();

/** Use contained bounded blob reads throughout a verification, including async request re-derivation. */
export function withContainedBlobReads<T>(maxBytes: number, verify: () => T): T {
  return containedReadLimit.run(maxBytes, verify);
}

function nextBlobId(): string {
  return `blob_${toBase32(randomBytes(16)).slice(0, 26)}`;
}

function blobIndexPath(workspace: string): string {
  return join(blobsRoot(workspace), "index.jsonl");
}

function blobIndexSigPath(workspace: string): string {
  return join(blobsRoot(workspace), "index.jsonl.sig");
}

function readBlobIndexRows(workspace: string): BlobIndexRow[] {
  const path = blobIndexPath(workspace);
  return parseBlobIndex(pathExists(path) ? readUtf8(path) : null);
}

function parseBlobIdFromPath(payloadPath: string): string | null {
  const name = basename(payloadPath);
  const match = name.match(/^(blob_[a-z2-7]{26})\.blob$/);
  return match?.[1] ?? null;
}

/**
 * Whether the file a row names for its payload is there. A row can come from a bundle made elsewhere, so only a file of
 * this workspace counts; `readStoredBlob` opens no other.
 */
export function storedPayloadExists(workspace: string, payloadPath: string): boolean {
  const file = join(workspace, payloadPath);
  return isWithin(workspace, file) && pathExists(file);
}

function readStoredBlob(workspace: string, payloadPath: string): Buffer {
  const limit = containedReadLimit.getStore();
  return limit === undefined ? readFileSync(containedPath(workspace, "the workspace", payloadPath)) : readContained(workspace, payloadPath, limit);
}

type BoundedBlobFailure =
  "missing-payload" | "unsafe-payload" | "payload-too-large" | "payload-key-unavailable" | "payload-unreadable" | "tampered-payload";

export class BoundedBlobReadError extends Error {
  constructor(readonly reason: BoundedBlobFailure, cause?: unknown) {
    super(reason, { cause });
  }
}

/** Translate readContained's filesystem refusals without publishing its path-bearing error messages. */
function boundedBlobFileFailure(error: unknown): BoundedBlobFailure {
  const code = (error as NodeJS.ErrnoException | null)?.code;
  if (code === "ENOENT") return "missing-payload";
  if (code === "ELOOP" || code === "ENOTDIR") return "unsafe-payload";
  const text = error instanceof Error ? error.message : "";
  if (/ exceeds \d+ bytes$/.test(text) || text === "Evidence input must be a bounded regular file") return "payload-too-large";
  if (/ is (?:a symlink; refusing to follow it|not a (?:regular file|directory))$|; refusing a hard link$/.test(text)) return "unsafe-payload";
  return "payload-unreadable";
}

/** Adapt replay's plaintext limit and signed locator to the shared stored-byte limit. */
function readReplayBlob(workspace: string, payloadPath: string, blobId: string | null, maxBytes: number): Buffer {
  const name = basename(payloadPath);
  if (payloadPath !== join(".amc", "blobs", name) || (blobId === null && !/^[0-9a-f]{64}\.txt$/.test(name))) {
    throw new BoundedBlobReadError("unsafe-payload");
  }
  const limit = maxBytes + (blobId === null ? 0 : blobEnvelopeOverhead);
  if (!Number.isSafeInteger(limit) || maxBytes < 0) throw new BoundedBlobReadError("payload-unreadable");
  try {
    return withContainedBlobReads(Math.min(limit, containedReadLimit.getStore() ?? limit),
      () => readStoredBlob(workspace, `.amc/blobs/${name}`));
  } catch (error) {
    throw new BoundedBlobReadError(boundedBlobFileFailure(error), error);
  }
}

function readLegacyOrEncryptedBlob(workspace: string, payloadPath: string, maxBytes?: number): {
  encrypted: boolean;
  blobId: string | null;
  bytes: Buffer;
} {
  const blobId = parseBlobIdFromPath(payloadPath);
  const protectedLedger = protectedLedgerEnabled(workspace);
  if (protectedLedger && !blobId) throw new BoundedBlobReadError("unsafe-payload");
  const limit = maxBytes ?? (protectedLedger ? loadOpsPolicy(workspace).opsPolicy.retention.maxBlobBytes : undefined);
  const bytes = limit === undefined ? readStoredBlob(workspace, payloadPath)
    : readReplayBlob(workspace, payloadPath, blobId, limit);
  if (!blobId) {
    return { encrypted: false, blobId: null, bytes };
  }
  try {
    decodeBlobV1(bytes, blobId);
    return { encrypted: true, blobId, bytes };
  } catch (error) {
    if (maxBytes !== undefined || protectedLedger) throw new BoundedBlobReadError("tampered-payload", error);
    return { encrypted: false, blobId: null, bytes };
  }
}

/** The vault signer re-checked under the publication lock, as one check pass (its nested key-set checks run once). */
const assertVaultBlobSignerCurrent = inCheckPass((workspace: string, privateKeyPem: string, unvaulted: boolean): void => {
  assertVaultMaySign(workspace, "artifact-seal");
  const unlocked = vaultStatus(workspace).unlocked;
  if (unvaulted) {
    if (process.env.AMC_NO_SIGN !== "1" || unlocked) throw new Error("blob signing mode changed before publication; retry");
  } else {
    if (!unlocked) throw new Error("the vault was locked before blob publication");
    assertSigningKeyUsable(workspace, "artifact-seal", publicKeyFromPrivate(privateKeyPem), "file");
  }
});

export function storeEncryptedBlob(workspace: string, plaintext: Buffer): {
  blobId: string;
  path: string;
  payloadSha256: string;
  keyVersion: number;
  encryptedBytes: number;
} {
  assertStorageAdmission(workspace);
  const policy = loadOpsPolicy(workspace);
  const protectedLedger = pinProtectedLedger(workspace);
  if (!protectedLedger && !policy.opsPolicy.encryption.blobEncryptionEnabled) {
    throw new Error("blob encryption disabled by ops policy; refusing encrypted blob write");
  }
  if (plaintext.byteLength > policy.opsPolicy.retention.maxBlobBytes) {
    throw new Error(
      `blob payload exceeds maxBlobBytes (${plaintext.byteLength} > ${policy.opsPolicy.retention.maxBlobBytes})`
    );
  }

  const prepared = prepareBlobAppend(workspace);
  const keyMeta = prepared?.metadata.metadata ?? ensureBlobKey(workspace);
  if (protectedLedger && keyMeta.keyVersion === 0) throw new Error("protected ledger requires a vaulted blob key");
  const key = readBlobKeyMaterial(workspace, keyMeta.keyVersion);
  // Resolve/migrate any ordinary vault key before taking the common local publication lock.
  const privateKeyPem = prepared === null ? getSigningKey(workspace, "artifact-seal") : null;
  const unvaulted = prepared === null && process.env.AMC_NO_SIGN === "1" && !vaultStatus(workspace).unlocked;
  const postgres = keyMeta.keyVersion === 0 ? null : prepareBlobReferences(workspace, prepared === null);
  return withBlobIndexLock(workspace, () => {
  if (prepared === null) assertVaultBlobSignerCurrent(workspace, privateKeyPem!, unvaulted);
  let blobId = nextBlobId();
  while (pathExists(join(blobV1Dir(workspace), `${blobId}.blob`))) {
    blobId = nextBlobId();
  }
  if (!blobIdRegex.test(blobId)) {
    throw new Error(`invalid generated blob id: ${blobId}`);
  }
  const envelope = encryptBlobV1({
    blobId,
    keyVersion: keyMeta.keyVersion,
    key,
    plaintext
  });
  const encoded = encodeBlobV1(envelope);
  const fullPath = join(blobV1Dir(workspace), `${blobId}.blob`);
  const storedPath = join(".amc", "blobs", `${blobId}.blob`);
  const row = () => ({ ts: Date.now(), blobId, keyVersion: keyMeta.keyVersion, path: storedPath,
    payloadSha256: envelope.payloadSha256, encryptedBytes: encoded.byteLength });
  if (prepared === null) {
    publishDefaultBlob(workspace, row(), privateKeyPem!, postgres, () => writeFileAtomic(fullPath, encoded, 0o600));
  } else {
    const final = finishBlobAppend(prepared, row(), key, postgres), published: string[] = [];
    try {
      writeFileAtomic(fullPath, encoded, 0o600); published.push(storedPath);
      writeFileAtomic(blobIndexPath(workspace), `${final.indexBytes?.toString("utf8") ?? ""}${JSON.stringify(final.row)}\n`, 0o644); published.push(".amc/blobs/index.jsonl");
      writeFileAtomic(blobIndexSigPath(workspace), JSON.stringify(final.signature, null, 2), 0o644); published.push(".amc/blobs/index.jsonl.sig");
    } catch (error) { throw new BlobPublicationIncompleteError(published, error); }
  }

  return {
    blobId,
    path: storedPath,
    payloadSha256: envelope.payloadSha256,
    keyVersion: keyMeta.keyVersion,
    encryptedBytes: encoded.byteLength
  };
  });
}

export function loadBlobPlaintext(workspace: string, payloadPath: string, maxBytes?: number): {
  bytes: Buffer;
  payloadSha256: string;
  blobId: string | null;
} {
  if (protectedLedgerEnabled(workspace) && isLegacyLedgerBlob(payloadPath)) {
    const bytes = readSealedLegacyBlob(workspace, payloadPath, maxBytes ?? loadOpsPolicy(workspace).opsPolicy.retention.maxBlobBytes);
    return { bytes, payloadSha256: sha256Hex(bytes), blobId: null };
  }
  const read = readLegacyOrEncryptedBlob(workspace, payloadPath, maxBytes);
  if (!read.encrypted || !read.blobId) {
    return {
      bytes: read.bytes,
      payloadSha256: sha256Hex(read.bytes),
      blobId: null
    };
  }
  const envelope = decodeBlobV1(read.bytes, read.blobId);
  if (protectedLedgerEnabled(workspace) && (envelope.keyVersion === 0 || process.env.AMC_NO_SIGN === "1")) {
    throw new Error("protected ledger refuses an unvaulted blob key");
  }
  let key: Buffer;
  try {
    let keyFileBytes: Buffer | undefined;
    if (maxBytes !== undefined) {
      if (envelope.keyVersion === 0) keyFileBytes = readContained(workspace, ".amc/blobs/unvaulted.key", 128);
      else if (process.env.AMC_NO_SIGN !== "1") keyFileBytes = readContained(workspace, ".amc/vault.amcvault", 16 * 1024 * 1024);
    }
    key = readBlobKeyMaterial(workspace, envelope.keyVersion, keyFileBytes);
  } catch (error) {
    if (maxBytes === undefined) throw error;
    throw new BoundedBlobReadError("payload-key-unavailable", error);
  }
  let plaintext: Buffer;
  try {
    plaintext = decryptBlobV1({ blobId: read.blobId, key, envelope });
  } catch (error) {
    if (maxBytes === undefined) throw error;
    // A failure with the public legacy fallback for a versioned key can also mean the real vault is locked.
    const reason = envelope.keyVersion !== 0 && process.env.AMC_NO_SIGN === "1" ? "payload-key-unavailable" : "tampered-payload";
    throw new BoundedBlobReadError(reason, error);
  }
  return {
    bytes: plaintext,
    payloadSha256: envelope.payloadSha256,
    blobId: read.blobId
  };
}

export function loadBlobMetadata(workspace: string, payloadPath: string): {
  encrypted: boolean;
  payloadSha256: string;
  blobId: string | null;
  keyVersion: number | null;
  encryptedBytes: number;
} {
  if (protectedLedgerEnabled(workspace) && isLegacyLedgerBlob(payloadPath)) {
    const meta = sealedLegacyBlobMetadata(workspace, payloadPath, loadOpsPolicy(workspace).opsPolicy.retention.maxBlobBytes);
    return { ...meta, encrypted: true, blobId: null, keyVersion: null };
  }
  const read = readLegacyOrEncryptedBlob(workspace, payloadPath);
  if (!read.encrypted || !read.blobId) {
    return {
      encrypted: false,
      payloadSha256: sha256Hex(read.bytes),
      blobId: null,
      keyVersion: null,
      encryptedBytes: read.bytes.byteLength
    };
  }
  const envelope = decodeBlobV1(read.bytes, read.blobId);
  return {
    encrypted: true,
    payloadSha256: envelope.payloadSha256,
    blobId: read.blobId,
    keyVersion: envelope.keyVersion,
    encryptedBytes: read.bytes.byteLength
  };
}

export function listStoredBlobs(workspace: string): Array<{ blobId: string; path: string; bytes: number }> {
  const dir = blobV1Dir(workspace);
  if (!pathExists(dir)) {
    return [];
  }
  return readdirSync(dir)
    .filter((name) => name.endsWith(".blob"))
    .map((name) => {
      const blobId = name.replace(/\.blob$/, "");
      const full = join(dir, name);
      const bytes = readFileSync(full).byteLength;
      return {
        blobId,
        path: join(".amc", "blobs", name),
        bytes
      };
    })
    .sort((a, b) => a.blobId.localeCompare(b.blobId));
}

interface BlobSignatureCheck {
  valid: boolean;
  signatureExists: boolean;
  reason: string | null;
  path: string;
  sigPath: string;
}

export function verifyBlobIndexSignature(workspace: string, trust?: TrustContext): BlobSignatureCheck {
  const path = blobIndexPath(workspace);
  const sigPath = blobIndexSigPath(workspace);
  try {
    const state = readBlobAuthorityState(workspace);
    if (state !== null) {
      const snapshot = snapshotBlobIndex(workspace); verifyBlobAuthorityIndex(workspace, state, snapshot); admitBlobAuthorityIndex(state, snapshot, trust ?? loadTrustContext());
      return { valid: true, signatureExists: snapshot.signature !== null, reason: null, path, sigPath };
    }
  } catch { return { valid: false, signatureExists: pathExists(sigPath), reason: "blob-index authority verification failed", path, sigPath }; }
  return defaultIndexSignature(workspace);
}

function defaultIndexSignature(workspace: string, inspectedHead?: string): BlobSignatureCheck {
  const path = blobIndexPath(workspace);
  const sigPath = blobIndexSigPath(workspace);
  if (!pathExists(path)) {
    if (pathExists(sigPath)) return { valid: false, signatureExists: true, reason: "blob index missing", path, sigPath };
    if (inspectedHead) return { valid: false, signatureExists: false, reason: "blob index disappeared during verification", path, sigPath };
    if (pathExists(join(workspace, unsignedBlobIndex)))
      return { valid: false, signatureExists: false, reason: "unsigned development captures have no signed index", path, sigPath };
    return { valid: true, signatureExists: false, reason: null, path, sigPath };
  }
  if (!pathExists(sigPath)) {
    return { valid: false, signatureExists: false, reason: "blob index signature missing", path, sigPath };
  }
  try {
    const sig = blobIndexSignatureSchema.parse(JSON.parse(readUtf8(sigPath)) as unknown);
    if (sig.v !== 1) return { valid: false, signatureExists: true, reason: "unbound blob index has a provider sidecar", path, sigPath };
    // The signed chain head must match the index's actual last-row hash. A
    // truncation, an excised row, or an appended forgery all move this head, and
    // the attacker cannot re-sign the new head without the auditor key. The
    // per-row linkage itself is verified by verifyBlobIndexChain; here we only
    // need the head, read in O(1).
    const lastHash = lastBlobIndexHash(workspace);
    if (sig.lastHash !== lastHash || (inspectedHead !== undefined && sig.lastHash !== inspectedHead)) {
      return { valid: false, signatureExists: true, reason: "blob index last hash mismatch", path, sigPath };
    }
    const valid = verifyHexDigestAny(sig.lastHash, sig.signature, getPublicKeyHistory(workspace, "auditor"));
    return {
      valid,
      signatureExists: true,
      reason: valid ? null : "signature verification failed",
      path,
      sigPath
    };
  } catch (error) {
    return { valid: false, signatureExists: true, reason: String(error), path, sigPath };
  }
}

/** Inspect the rows and their signature in one check. Callers can match signed ledger references
 * against the very same rows without a second read of a potentially different index. */
export function inspectBlobIndex(workspace: string, trust?: TrustContext): { errors: string[]; rows: BlobIndexRow[] } {
  const errors: string[] = [];
  try {
    const state = readBlobAuthorityState(workspace);
    if (state !== null) { const snapshot = snapshotBlobIndex(workspace); verifyBlobAuthorityIndex(workspace, state, snapshot); admitBlobAuthorityIndex(state, snapshot, trust ?? loadTrustContext());
      return { errors: [], rows: snapshot.rows }; }
  } catch { return { errors: ["blob-index authority verification failed"], rows: [] }; }
  let rows: BlobIndexRow[];
  try { rows = readBlobIndexRows(workspace); }
  catch { return { errors: ["invalid blob index rows"], rows: [] }; }
  let prev = "";
  for (const row of rows) {
    if (row.v !== 1) errors.push(`unbound blob index has a provider row at ${row.blobId}`);
    if (row.prev !== prev) {
      errors.push(`blob index chain mismatch at ${row.blobId}`);
    }
    if (row.hash !== blobRowHash(row)) {
      errors.push(`blob index hash mismatch at ${row.blobId}`);
    }
    prev = row.hash;
  }
  const sig = defaultIndexSignature(workspace, prev);
  if (!sig.valid) {
    errors.push(`blob index signature invalid: ${sig.reason ?? "unknown reason"}`);
  }
  return { errors, rows };
}

export function verifyBlobIndexChain(workspace: string, trust?: TrustContext): { ok: boolean; errors: string[]; rows: number } {
  const { errors, rows } = inspectBlobIndex(workspace, trust);
  return { ok: errors.length === 0, errors, rows: rows.length };
}

export function blobPathFromId(blobId: string): string {
  return join(".amc", "blobs", `${blobId}.blob`);
}

export function maybeBlobIdFromPayloadPath(payloadPath: string | null): string | null {
  if (!payloadPath) {
    return null;
  }
  return parseBlobIdFromPath(payloadPath);
}

export function toWorkspaceRelativePath(workspace: string, fullPath: string): string {
  const rel = relative(workspace, fullPath);
  return rel.startsWith(".amc") ? rel : fullPath;
}
