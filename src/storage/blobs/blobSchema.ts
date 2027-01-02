import { z } from "zod";
import { assertNoDuplicateJsonKeys, isCanonicalSignatureBase64 } from "../../utils/json.js";

const blobIndexV1RowSchema = z.object({
  v: z.literal(1),
  ts: z.number().int(),
  blobId: z.string().min(1),
  // 0 marks a blob whose key was generated without a vault (AMC_NO_SIGN):
  // random and per-workspace, but stored beside the blobs rather than sealed.
  // Versions start at 1, so no pre-existing record carries it, and an auditor
  // reading an index can tell which blobs had the weaker protection.
  keyVersion: z.number().int().min(0),
  path: z.string().min(1),
  payloadSha256: z.string().length(64),
  encryptedBytes: z.number().int().min(0),
  prev: z.string().default(""),
  hash: z.string().length(64)
});

const hex = z.string().regex(/^[0-9a-f]{64}$/);
const blobIndexV2RowSchema = z.strictObject({ ...blobIndexV1RowSchema.omit({ hash: true }).shape, v: z.literal(2),
  ts: z.number().int().positive().safe(), prev: z.union([hex, z.literal("")]), payloadSha256: hex, authoritySha256: hex, hash: hex });
export const blobIndexRowSchema = z.discriminatedUnion("v", [blobIndexV1RowSchema, blobIndexV2RowSchema]);
export type BlobIndexRow = z.infer<typeof blobIndexRowSchema>;

/** The file of one saved text: a locked one has a signed line in the index, the name of an older one is the digest of its words. */
export const isPayloadFile = (path: string): boolean =>
  /^\.amc[\\/]blobs[\\/](?:v1[\\/])?(?:blob_[a-z2-7]{26}\.blob|[a-f0-9]{64}\.txt)$/.test(path);

/** Writers append one newline-terminated JSON object. Check exactly that framing on
 * every read, so a successful migration check also admits the next append. */
export const maxBlobIndexRowBytes = 4096;
export function parseBlobIndexLine(line: string): BlobIndexRow {
  if (!line.trim() || Buffer.byteLength(line) >= maxBlobIndexRowBytes) throw new Error("Empty or oversized blob index row.");
  const value = JSON.parse(line) as unknown;
  assertNoDuplicateJsonKeys(line);
  return blobIndexRowSchema.parse(value);
}

export function parseBlobIndex(text: string | null): BlobIndexRow[] {
  if (text === null) return [];
  if (!text.endsWith("\n")) throw new Error("The blob index ends in an incomplete row.");
  const ids = new Set<string>();
  return text.slice(0, -1).split("\n").map(line => {
    const row = parseBlobIndexLine(line);
    if (ids.has(row.blobId)) throw new Error("A blob id occurs twice in the index.");
    ids.add(row.blobId);
    return row;
  });
}

const blobIndexV1SignatureSchema = z.object({
  v: z.literal(1),
  ts: z.number().int(),
  // The signed value. Each index row hashes its predecessor, so this chain head
  // transitively commits to every row — signing it authenticates the whole
  // ordered history without reading the whole file, the same way the evidence
  // ledger signs its chain head rather than re-digesting the database.
  lastHash: z.string(),
  signature: z.string().min(1),
  signer: z.literal("auditor")
});

const blobIndexV2SignatureSchema = z.strictObject({ ...blobIndexV1SignatureSchema.shape, v: z.literal(2),
  authoritySha256: hex, lastHash: hex, signature: z.string().refine(isCanonicalSignatureBase64) });
export const blobIndexSignatureSchema = z.discriminatedUnion("v", [blobIndexV1SignatureSchema, blobIndexV2SignatureSchema]);
export type BlobIndexSignature = z.infer<typeof blobIndexSignatureSchema>;

export const blobKeyCurrentSchema = z.object({
  v: z.literal(1),
  // 0 marks a blob whose key was generated without a vault (AMC_NO_SIGN):
  // random and per-workspace, but stored beside the blobs rather than sealed.
  // Versions start at 1, so no pre-existing record carries it, and an auditor
  // reading an index can tell which blobs had the weaker protection.
  keyVersion: z.number().int().min(0),
  createdTs: z.number().int(),
  algorithm: z.literal("AES-256-GCM")
});

export type BlobKeyCurrent = z.infer<typeof blobKeyCurrentSchema>;

export const blobKeyCurrentSigSchema = z.object({
  digestSha256: z.string().length(64),
  signature: z.string().min(1),
  signedTs: z.number().int(),
  signer: z.literal("auditor")
});

export type BlobKeyCurrentSig = z.infer<typeof blobKeyCurrentSigSchema>;

