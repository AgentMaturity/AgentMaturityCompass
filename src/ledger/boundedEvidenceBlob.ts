import { join } from "node:path";
import { loadBlobPlaintext, maybeBlobIdFromPayloadPath } from "../storage/blobs/blobStore.js";
import { decodeBlobV1, decryptBlobV1 } from "../storage/blobs/blobEncryptor.js";
import { readBlobKeyMaterial } from "../storage/blobs/blobKeys.js";
import type { EvidenceEvent } from "../types.js";
import { readContained } from "../utils/containedFs.js";
import { pathExists } from "../utils/fs.js";
import { sha256Hex } from "../utils/hash.js";

function blobKey(workspace: string, keyVersion: number): Buffer {
  if (keyVersion !== 0) return readBlobKeyMaterial(workspace, keyVersion);
  // Version zero is the shared blob store's unvaulted key format.
  const encoded = readContained(workspace, ".amc/blobs/unvaulted.key", 128).toString("utf8").trim();
  const key = Buffer.from(encoded, "base64");
  if (key.length !== 32 || key.toString("base64") !== encoded) throw new Error("Invalid unvaulted blob key material");
  return key;
}

/** When bounded, read the stored object through the same descriptor that checks containment. */
export function readEvidenceBlob(workspace: string, payloadPath: string, maxBytes?: number): { bytes: Buffer; payloadSha256: string } {
  if (maxBytes === undefined) return loadBlobPlaintext(workspace, payloadPath);
  const bytes = readContained(workspace, payloadPath.replaceAll("\\", "/"), maxBytes);
  const blobId = maybeBlobIdFromPayloadPath(payloadPath);
  let envelope: ReturnType<typeof decodeBlobV1> | null = null;
  // A legacy raw payload can have the encrypted object's filename pattern.
  if (blobId !== null) {
    try { envelope = decodeBlobV1(bytes, blobId); } catch { /* Its signed raw-byte digest still has to verify. */ }
  }
  if (blobId === null || envelope === null) return { bytes, payloadSha256: sha256Hex(bytes) };
  return { bytes: decryptBlobV1({ blobId, envelope, key: blobKey(workspace, envelope.keyVersion) }),
    payloadSha256: envelope.payloadSha256 };
}

/** Compare the bytes and the encrypted header against the event's signed payload digest. */
export function evidenceBlobProblem(workspace: string, event: EvidenceEvent, path: string | null, maxBytes?: number): string | null {
  const expected = event.payload_sha256;
  const mismatch = `Event ${event.id} payload hash mismatch`;
  if (!path) return expected === sha256Hex(Buffer.alloc(0)) ? null : mismatch;
  if (maxBytes === undefined && !pathExists(join(workspace, path))) return `Missing blob file for event ${event.id}`;
  const loaded = readEvidenceBlob(workspace, path, maxBytes);
  return sha256Hex(loaded.bytes) === expected && loaded.payloadSha256 === expected ? null : mismatch;
}
