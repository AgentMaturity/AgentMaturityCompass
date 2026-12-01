import { join } from "node:path";
import { readContained } from "../../utils/containedFs.js";
import { writeFileAtomic } from "../../utils/fs.js";
import { sha256Hex } from "../../utils/hash.js";
import { assertStorageAdmission } from "../../residency/checkEgress.js";
import { withDeletionGate } from "../../residency/deletionGate.js";
import { decryptField, encryptField, isEncryptedField } from "./ledgerCipher.js";

export const isLegacyLedgerBlob = (path: string): boolean => /^\.amc[\\/]blobs[\\/][a-f0-9]{64}\.txt$/.test(path);
const blobAad = (rowId: string) => ({ table: "blobs", rowId, column: "legacy_payload" });

function readLegacyBytes(workspace: string, path: string, maxBytes: number, migrating: boolean): { bytes: Buffer; encrypted: boolean; storedBytes: number } {
  if (!isLegacyLedgerBlob(path)) throw new Error("protected ledger refuses unmanaged legacy blob");
  const digest = path.slice(-68, -4);
  const stored = readContained(workspace, path, Math.ceil(maxBytes * 16 / 9) + 256);
  const value = stored.toString("utf8");
  const encrypted = isEncryptedField(value);
  if (!encrypted && !migrating) throw new Error("protected ledger refuses plaintext legacy blob");
  const bytes = encrypted ? Buffer.from(decryptField(workspace, value, blobAad(digest), true), "base64") : stored;
  if (bytes.length > maxBytes || sha256Hex(bytes) !== digest) throw new Error("legacy blob payload authentication failed");
  return { bytes, encrypted, storedBytes: stored.byteLength };
}

export function readSealedLegacyBlob(workspace: string, path: string, maxBytes: number): Buffer {
  return readLegacyBytes(workspace, path, maxBytes, false).bytes;
}

export function sealLegacyBlob(workspace: string, path: string, maxBytes: number): void {
  if (readLegacyBytes(workspace, path, maxBytes, true).encrypted) return;
  withDeletionGate({ workspace, executor: "ledger-encryption.replace-legacy-blob", target: { kind: "blobs" } }, () => {
    assertStorageAdmission(workspace);
    const { bytes, encrypted } = readLegacyBytes(workspace, path, maxBytes, true);
    if (!encrypted) writeFileAtomic(join(workspace, path), encryptField(workspace, bytes.toString("base64"), blobAad(sha256Hex(bytes))), 0o600);
  });
}

export function sealedLegacyBlobMetadata(workspace: string, path: string, maxBytes: number): { payloadSha256: string; encryptedBytes: number } {
  const { bytes, storedBytes } = readLegacyBytes(workspace, path, maxBytes, false);
  return { payloadSha256: sha256Hex(bytes), encryptedBytes: storedBytes };
}
