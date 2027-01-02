import type { EvidenceEvent } from "../types.js";
import { join } from "node:path";
import { decryptField, inlinePayloadAad } from "../ledger/encryption/ledgerCipher.js";
import { sanitizeMetaForHash } from "../ledger/eventHash.js";
import { decodeBlobV1, decryptBlobV1 } from "../storage/blobs/blobEncryptor.js";
import { readBlobKeyMaterial } from "../storage/blobs/blobKeys.js";
import { readContained, readContainedOrNull } from "../utils/containedFs.js";
import { sha256Hex } from "../utils/hash.js";
import { CHECKPOINT_SALT_BYTES } from "../tools/builtin/fileCheckpoint.js";
import { readSpilled } from "./spill/spillStore.js";
import { extractSpillRef, parseSpillLocator, SPILL_META_KEY } from "./spill/spillTypes.js";

export type SubjectSearchField = "inline" | "blob" | "metadata" | "spill" | "pre-image";
type SubjectContentOmission = "payload-unavailable" | "spill-unavailable" | "unsupported-content" | "byte-limit" | "archived-or-pruned";
const SUBJECT_FIELD_BYTES = 256 * 1024;

const EMPTY_PAYLOAD_SHA256 = sha256Hex(Buffer.alloc(0));
const BLOB_PATH = /^\.amc\/blobs\/(?:(blob_[a-z2-7]{26})\.blob|[0-9a-f]{64}\.(?:txt|json))$/;
const UTF8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

interface ContentReader {
  candidate(field: SubjectSearchField, text: string): void;
  omit(code: SubjectContentOmission): void;
  done(): boolean;
}

function safeBlob(workspace: string, relative: string): Buffer {
  const match = BLOB_PATH.exec(relative);
  if (match === null) throw new Error("Unsupported payload path.");
  const bytes = readContained(workspace, relative, SUBJECT_FIELD_BYTES);
  const blobId = match[1];
  if (blobId === undefined) return bytes;
  const envelope = decodeBlobV1(bytes, blobId);
  if (envelope.keyVersion === 0) readContained(workspace, ".amc/blobs/unvaulted.key", 256);
  const key = Buffer.from(readBlobKeyMaterial(workspace, envelope.keyVersion));
  try { return decryptBlobV1({ blobId, key, envelope }); }
  finally { key.fill(0); }
}

function checkedText(bytes: Buffer, reader: ContentReader, field: SubjectSearchField): void {
  if (bytes.length > SUBJECT_FIELD_BYTES) { reader.omit("byte-limit"); return; }
  let text: string;
  try { text = UTF8.decode(bytes); }
  catch { reader.omit("unsupported-content"); return; }
  reader.candidate(field, text);
}

function payload(workspace: string, row: EvidenceEvent, reader: ContentReader): void {
  const path = row.canonical_payload_path ?? row.payload_path;
  const inline = row.canonical_payload_inline ?? row.payload_inline;
  // An archived row still has its words. Their digest is checked below, as for every other row.
  if (row.payload_pruned === 1) { reader.omit("archived-or-pruned"); return; }
  if (!inline && !path && row.payload_sha256 === EMPTY_PAYLOAD_SHA256) return;
  if (inline !== null && Buffer.byteLength(inline) > SUBJECT_FIELD_BYTES) { reader.omit("byte-limit"); return; }
  let bytes: Buffer;
  try {
    bytes = inline !== null ? Buffer.from(decryptField(workspace, inline, inlinePayloadAad(row.id)), "utf8")
      : path !== null ? safeBlob(workspace, path) : Buffer.alloc(0);
  } catch (error) {
    const oversized = path !== null && error instanceof Error && error.message === `${join(workspace, path)} exceeds ${SUBJECT_FIELD_BYTES} bytes`;
    reader.omit(oversized ? "byte-limit" : "payload-unavailable");
    return;
  }
  if (sha256Hex(bytes) !== row.payload_sha256) { reader.omit("payload-unavailable"); return; }
  checkedText(bytes, reader, inline !== null ? "inline" : "blob");
}

function spill(workspace: string, row: EvidenceEvent, meta: Record<string, unknown>, reader: ContentReader): void {
  if (meta[SPILL_META_KEY] == null) return;
  const ref = extractSpillRef(row.meta_json);
  const locator = ref?.locator == null ? null : parseSpillLocator(ref.locator);
  if (ref === null || locator === null || locator.sessionHash !== sha256Hex(row.session_id)) { reader.omit("spill-unavailable"); return; }
  if (ref.bytes > SUBJECT_FIELD_BYTES) { reader.omit("byte-limit"); return; }
  const result = readSpilled(workspace, ref);
  if (result.status !== "ok") { reader.omit("spill-unavailable"); return; }
  const preImage = row.event_type === "tool/spill-commitment" && meta.subject === "file/checkpoint";
  if (preImage && result.bytes.length <= CHECKPOINT_SALT_BYTES) return;
  checkedText(preImage ? result.bytes.subarray(CHECKPOINT_SALT_BYTES) : result.bytes, reader, preImage ? "pre-image" : "spill");
}

function metadataTexts(meta: unknown, reader: ContentReader): void {
  const pending = [meta];
  while (pending.length && !reader.done()) {
    const item = pending.pop();
    if (typeof item === "string") reader.candidate("metadata", item);
    else if (item !== null && typeof item === "object") {
      for (const [key, value] of Object.entries(item)) {
        if (reader.done()) return;
        if (!Array.isArray(item)) reader.candidate("metadata", key);
        pending.push(value);
      }
    }
  }
}

export function readSubjectRowContent(workspace: string, row: EvidenceEvent, reader: ContentReader): void {
  if (Buffer.byteLength(row.meta_json) > SUBJECT_FIELD_BYTES) { reader.omit("byte-limit"); return; }
  // Receipt fields are added after the row hash. Neither their keys nor values are verified by the row signature.
  const sanitized = sanitizeMetaForHash(row.meta_json);
  try {
    const meta: unknown = JSON.parse(sanitized);
    metadataTexts(meta, reader);
    if (!reader.done() && meta !== null && typeof meta === "object" && !Array.isArray(meta)) spill(workspace, row, meta as Record<string, unknown>, reader);
  } catch { reader.omit("unsupported-content"); }
  if (!reader.done()) payload(workspace, row, reader);
}

/** Legacy vault readers dereference this file. Check it before search and never unlock or migrate it here. */
export function checkSubjectVaultPath(workspace: string): void {
  readContainedOrNull(workspace, ".amc/vault.amcvault", 2 * 1024 * 1024);
}
