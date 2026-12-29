/**
 * Retention-state verification for evidence payloads.
 *
 * Split from ledgerVerification.ts: these three checks answer one question --
 * "are this event's bytes, or the signed proofs excusing their absence, exactly
 * what the row claims?" -- and share no state with the chain, session, or
 * config verifiers that remain there. Same discipline applies: nothing here
 * writes.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { pathExists } from "../utils/fs.js";
import { sha256Hex } from "../utils/hash.js";
import { loadBlobMetadata, loadBlobPlaintext, storedPayloadExists } from "../storage/blobs/blobStore.js";
import { loadCurrentBlobKey, readBlobKeyMaterial, VaultLockedError, verifyBlobCurrentKeySignature } from "../storage/blobs/blobKeys.js";
import { isPayloadFile } from "../storage/blobs/blobSchema.js";
import type { RetentionProofIndex } from "../ops/retention/retentionArchive.js";
import type { EvidenceEvent } from "../types.js";
import { inlinePlaintextOrNull, isEncryptedField } from "./encryption/ledgerCipher.js";
import { protectedLedgerEnabled } from "./encryption/protectedProfile.js";

/** How the line about a payload file ends under `blobKeyOptional: "closed"`: the file is there, or it is not. */
export const CLOSED = "its file stayed closed", GONE = "its file is not here";

export function verifyEvidencePayload(
  event: EvidenceEvent,
  workspace: string,
  errors: string[],
  externallyAuthenticatedPayloads?: ReadonlyMap<string, string>,
  retentionProofs?: RetentionProofIndex,
  /** Rows whose payload could not be checked here (key out of reach): reported, never counted as verified. */
  notEvaluated?: string[],
  /**
   * WP35c: an encrypted blob whose vaulted key is held by a locked vault here is listed in `notEvaluated` instead of
   * failing, as an encrypted inline payload always is. Only for a reader of the signed metadata (a delegated child's hook
   * forwarder, which never holds the vault passphrase) and for the CLI verify commands, which report such a row as not
   * evaluated and never as a pass (B1); every other key or blob failure still fails (blobKeyOutOfReach).
   * "closed" opens no payload file and lists every one of them, also one that is gone: only for a caller that compares
   * the files with their signed lines itself (ops/backup/recordCheck.ts).
   */
  blobKeyOptional: boolean | "closed" = false
): void {
  verifyEventRetentionState(event, workspace, errors, retentionProofs);
  const protectedLedger = protectedLedgerEnabled(workspace);
  if (protectedLedger && [event.payload_inline, event.canonical_payload_inline].some(value => value != null && !isEncryptedField(value))) {
    errors.push(`Event ${event.id} has unprotected inline payload`);
    return;
  }
  if (event.payload_inline !== null) {
    // P2-09: never trust either inline column alone. Each is opened where encrypted; "not evaluated" is reported only
    // when the key is out of reach (provider unreachable or vault locked), never counted as verified. Any other failure
    // (missing or rolled-back key file, unknown key version, a ciphertext that does not open) is an error.
    let plain: string | null;
    let canonical: string | null;
    try {
      plain = inlinePlaintextOrNull(workspace, event.id, event.payload_inline);
      canonical = event.canonical_payload_inline === null || event.canonical_payload_inline === undefined || event.canonical_payload_inline === event.payload_inline
        ? plain : inlinePlaintextOrNull(workspace, event.id, event.canonical_payload_inline);
    } catch {
      errors.push(`Event ${event.id} payload authentication failed`);
      return;
    }
    const columnsDiffer = event.canonical_payload_inline != null && event.canonical_payload_inline !== event.payload_inline;
    if (plain === null || (columnsDiffer && canonical === null)) {
      if (columnsDiffer) errors.push(`Event ${event.id} payload_inline differs from canonical_payload_inline and cannot be compared without the ledger key`);
      else notEvaluated?.push(`Event ${event.id} payload not evaluated: the ledger key is unavailable here`);
      return;
    }
    if (columnsDiffer && canonical !== plain) errors.push(`Event ${event.id} payload_inline differs from canonical_payload_inline`);
    const payloadSha = sha256Hex(Buffer.from(plain, "utf8"));
    if (payloadSha !== event.payload_sha256) errors.push(`Event ${event.id} payload hash mismatch`);
    return;
  }

  const payloadPath = event.payload_pruned === 1
    ? event.canonical_payload_path ?? event.payload_path ?? null
    : event.payload_path ?? event.canonical_payload_path ?? null;
  if (event.payload_pruned === 1 && (!payloadPath || !storedPayloadExists(workspace, payloadPath))) return;
  if (!payloadPath) {
    if (event.payload_sha256 !== sha256Hex(Buffer.alloc(0))) errors.push(`Event ${event.id} payload hash mismatch`);
    return;
  }
  if (blobKeyOptional === "closed" && isPayloadFile(payloadPath)) {
    // The name of an older file is its digest, so the row must name that one. The index holds the digest of a locked file.
    if (payloadPath.endsWith(".txt") && payloadPath.slice(-68, -4) !== event.payload_sha256) errors.push(`Event ${event.id} payload hash mismatch`);
    else notEvaluated?.push(`Event ${event.id} payload not evaluated: ${storedPayloadExists(workspace, payloadPath) ? CLOSED : GONE}`);
    return;
  }
  if (!storedPayloadExists(workspace, payloadPath)) {
    errors.push(`Missing blob file for event ${event.id}`);
    return;
  }

  try {
    const loaded = loadBlobPlaintext(workspace, payloadPath);
    const plaintextSha = sha256Hex(loaded.bytes);
    if (plaintextSha !== event.payload_sha256 || loaded.payloadSha256 !== event.payload_sha256) {
      errors.push(`Event ${event.id} payload hash mismatch`);
    }
  } catch {
    const normalizedPath = payloadPath.replace(/\\/g, "/");
    const expectedStoredDigest = externallyAuthenticatedPayloads?.get(normalizedPath);
    if (expectedStoredDigest && !protectedLedger) {
      const actualStoredDigest = sha256Hex(readFileSync(join(workspace, payloadPath)));
      if (actualStoredDigest === expectedStoredDigest) return;
    }
    if (blobKeyOptional && blobKeyOutOfReach(workspace, payloadPath, event.payload_sha256)) {
      notEvaluated?.push(`Event ${event.id} payload not evaluated: the blob key is unavailable here`);
      return;
    }
    errors.push(`Event ${event.id} payload authentication failed`);
  }
}

/**
 * Whether `payloadPath` is an encrypted blob naming `payloadSha256`, under a key version this workspace issued (1 up to
 * the signed current version; rotation adds one), whose key is held by a locked vault here. The envelope header is not
 * authenticated without the key, so its version must be an issued one; any other key failure (the unvaulted key, the
 * no-sign key, a missing secret in an unlocked vault, bad key material) is not "out of reach".
 */
function blobKeyOutOfReach(workspace: string, payloadPath: string, payloadSha256: string): boolean {
  try {
    const meta = loadBlobMetadata(workspace, payloadPath);
    if (meta.keyVersion === null || meta.payloadSha256 !== payloadSha256 || !verifyBlobCurrentKeySignature(workspace).valid) return false;
    // Issued vaulted versions only: 0 is the unvaulted key, and none is above the signed current version.
    if (meta.keyVersion < 1 || meta.keyVersion > loadCurrentBlobKey(workspace).keyVersion) return false;
    readBlobKeyMaterial(workspace, meta.keyVersion);
    return false;
  } catch (error) {
    return error instanceof VaultLockedError;
  }
}

function verifyArchivedEventRetentionProof(
  event: EvidenceEvent,
  workspace: string,
  errors: string[],
  retentionProofs?: RetentionProofIndex
): EvidenceEvent | null {
  const archivedState = event.archived ?? 0;
  if (archivedState === 0) {
    if (event.archive_segment_id != null || event.archive_manifest_sha256 != null) {
      errors.push(`Event ${event.id} archive references exist without archived state`);
    }
    return null;
  }
  if (archivedState !== 1 || !event.archive_segment_id || !event.archive_manifest_sha256) {
    errors.push(`Event ${event.id} archived retention state invalid`);
    return null;
  }
  if (!retentionProofs) {
    errors.push(`Event ${event.id} signed retention proof missing`);
    return null;
  }
  const archived = retentionProofs.archivedEvents.get(event.id);
  if (!archived) {
    errors.push(`Event ${event.id} archived retention proof missing`);
    return null;
  }
  if (
    archived.segmentId !== event.archive_segment_id
    || archived.manifestSha256 !== event.archive_manifest_sha256
  ) {
    errors.push(`Event ${event.id} archive reference mismatch`);
  }

  const original = archived.event;
  const immutableFields: Array<keyof EvidenceEvent> = [
    "id",
    "ts",
    "session_id",
    "runtime",
    "event_type",
    "payload_sha256",
    "meta_json",
    "prev_event_hash",
    "event_hash",
    "writer_sig",
    "canonical_payload_path",
    "canonical_payload_inline",
    "blob_ref"
  ];
  for (const field of immutableFields) {
    if ((event[field] ?? null) !== (original[field] ?? null)) {
      if (field === "canonical_payload_inline" && !protectedLedgerEnabled(workspace)
          && original.canonical_payload_inline != null && !isEncryptedField(original.canonical_payload_inline)
          && isEncryptedField(event.canonical_payload_inline)) {
        try {
          if (inlinePlaintextOrNull(workspace, event.id, event.canonical_payload_inline) === original.canonical_payload_inline) continue;
        } catch { /* Authentication failure remains a proof mismatch. */ }
      }
      errors.push(`Event ${event.id} archived ${field} mismatch`);
    }
  }
  if ((original.archived ?? 0) !== 0 || (original.payload_pruned ?? 0) !== 0) {
    errors.push(`Event ${event.id} archive does not contain the pre-retention row`);
  }
  return original;
}

/** Only what the signed archive says about this row, without opening its payload. */
export function verifyEventRetentionState(
  event: EvidenceEvent,
  workspace: string,
  errors: string[],
  retentionProofs?: RetentionProofIndex
): void {
  const original = verifyArchivedEventRetentionProof(event, workspace, errors, retentionProofs);
  const prunedState = event.payload_pruned ?? 0;
  if (prunedState === 0) {
    if (event.payload_pruned_ts != null) {
      errors.push(`Event ${event.id} pruning timestamp exists without pruned state`);
    }
    return;
  }
  if (
    prunedState !== 1
    || event.archived !== 1
    || !original
    || !retentionProofs
    || !Number.isInteger(event.payload_pruned_ts)
    || Number(event.payload_pruned_ts) < event.ts
    || event.payload_path !== null
    || event.payload_inline !== null
  ) {
    errors.push(`Event ${event.id} pruned retention state invalid`);
    return;
  }

  const originalInline = original.canonical_payload_inline ?? original.payload_inline ?? null;
  if (originalInline !== null) {
    try {
      const plaintext = inlinePlaintextOrNull(workspace, event.id, originalInline);
      if (plaintext === null) errors.push(`Event ${event.id} archived payload key unavailable`);
      else if (sha256Hex(Buffer.from(plaintext, "utf8")) !== event.payload_sha256) {
        errors.push(`Event ${event.id} archived payload hash mismatch`);
      }
    } catch {
      errors.push(`Event ${event.id} archived payload authentication failed`);
    }
    return;
  }

  const originalPath = original.canonical_payload_path ?? original.payload_path ?? null;
  if (!originalPath) {
    if (event.payload_sha256 !== sha256Hex(Buffer.alloc(0))) {
      errors.push(`Event ${event.id} archived empty payload hash mismatch`);
    }
    return;
  }
  if (pathExists(join(workspace, originalPath))) return;
  if (!event.blob_ref) {
    errors.push(`Event ${event.id} missing retained payload without blob pruning proof`);
    return;
  }
  const prunedBlob = retentionProofs.prunedBlobs.get(event.blob_ref);
  if (!prunedBlob || prunedBlob.ts < Number(event.payload_pruned_ts)) {
    errors.push(`Event ${event.id} signed blob pruning proof missing`);
  }
}
