/**
 * Reading one evidence row's payload bytes back out of a workspace.
 *
 * WHY THIS IS SHARED. Two different consumers need the same answer, and they
 * must not be able to disagree about it: request derivation rebuilds a model
 * request from the rows it was assembled from (src/llm/request/requestSources.ts),
 * and the agent loop's inbox replays queued messages whose text is a row's
 * payload (src/agent/inbox.ts). If one of them treated a pruned row as missing
 * while the other treated it as readable, the same log would produce two
 * different stories about the same bytes.
 *
 * PRUNED IS NOT TAMPER. Retention may lawfully unlink a blob, at which point the
 * bytes genuinely cannot be read. That is reported as its own status, distinct
 * from a payload that is simply gone, because conflating a deletion someone was
 * entitled to perform with evidence of alteration turns a compliance feature
 * into a false alarm.
 *
 * The precedence below mirrors `verifyLedgerIntegrity` (`payload_pruned` first,
 * then the canonical path, then the live path) so that a row this function calls
 * pruned is the same row the verifier calls pruned.
 */
import { join } from "node:path";
import type { EvidenceEvent } from "../types.js";
import { BoundedBlobReadError, loadBlobPlaintext } from "../storage/blobs/blobStore.js";
import { decryptField, inlinePayloadAad, isEncryptedField, LedgerFieldAuthError } from "../ledger/encryption/ledgerCipher.js";
import { KeyProviderError } from "../keys/provider.js";
import { pathExists } from "../utils/fs.js";
import { sha256Hex } from "../utils/hash.js";
import { protectedLedgerEnabled } from "../ledger/encryption/protectedProfile.js";
import { loadOpsPolicy } from "../ops/policy.js";

const EMPTY_PAYLOAD_SHA256 = sha256Hex(Buffer.alloc(0));

/** The bytes of one row's payload, or the specific reason they are unavailable. */
export type EventPayloadRead =
  | { readonly status: "ok"; readonly bytes: Buffer }
  /** Lawfully deleted by retention. Not an alarm. */
  | { readonly status: "pruned" }
  /** Gone with no prune record, or unreadable. An alarm. */
  | { readonly status: "missing"; readonly detail: string };

type BoundedEventPayloadRead =
  | Exclude<EventPayloadRead, { status: "missing" }>
  | { readonly status: "tampered"; readonly reason: "tampered-payload" }
  | { readonly status: "missing"; readonly reason: "missing-payload" | "unsafe-payload" | "payload-too-large" | "payload-key-unavailable" | "payload-unreadable" };

function payloadReadFailure(error: unknown): BoundedEventPayloadRead {
  if (error instanceof LedgerFieldAuthError) return { status: "tampered", reason: "tampered-payload" };
  if (error instanceof BoundedBlobReadError) {
    return error.reason === "tampered-payload"
      ? { status: "tampered", reason: error.reason }
      : { status: "missing", reason: error.reason };
  }
  if (error instanceof KeyProviderError) return { status: "missing", reason: "payload-key-unavailable" };
  return { status: "missing", reason: "payload-unreadable" };
}

/** Use signed locators and enforce the plaintext cap before trusting the bytes. */
function readBoundedEventPayload(workspace: string, event: EvidenceEvent, maxBytes: number, localReadOnly = true): BoundedEventPayloadRead {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 0) return { status: "missing", reason: "payload-unreadable" };
  // Ledger encryption can replace a formerly plaintext inline value with ciphertext without rewriting its signed history.
  // Authenticate the current inline value when present, while honoring the signed choice of locator.
  const canonicalInline = event.canonical_payload_inline;
  const inline = canonicalInline == null && event.canonical_payload_path != null ? null : event.payload_inline ?? canonicalInline;
  const path = event.canonical_payload_path ?? event.payload_path;
  if (isEncryptedField(canonicalInline) && inline !== canonicalInline) return { status: "tampered", reason: "tampered-payload" };
  if (inline != null && !isEncryptedField(inline) && protectedLedgerEnabled(workspace)) return { status: "tampered", reason: "tampered-payload" };
  if (inline == null && path == null && event.payload_sha256 !== EMPTY_PAYLOAD_SHA256) {
    return { status: "missing", reason: "missing-payload" };
  }
  try {
    let bytes: Buffer;
    if (inline !== null && inline !== undefined) {
      // The ledger's base64url ciphertext also carries a nonce, tag and key version.
      const encodedLimit = isEncryptedField(inline) ? Math.ceil(maxBytes * 4 / 3) + 128 : maxBytes;
      if (inline.length > encodedLimit || Buffer.byteLength(inline, "utf8") > encodedLimit) {
        return { status: "missing", reason: "payload-too-large" };
      }
      const plain = decryptField(workspace, inline, inlinePayloadAad(event.id), localReadOnly);
      if (canonicalInline != null && canonicalInline !== inline && canonicalInline !== plain) {
        return { status: "tampered", reason: "tampered-payload" };
      }
      bytes = Buffer.from(plain, "utf8");
    } else {
      bytes = path == null ? Buffer.alloc(0) : loadBlobPlaintext(workspace, path, maxBytes).bytes;
    }
    if (bytes.length > maxBytes) return { status: "missing", reason: "payload-too-large" };
    if (sha256Hex(bytes) !== event.payload_sha256) return { status: "tampered", reason: "tampered-payload" };
    return { status: "ok", bytes };
  } catch (error) {
    return payloadReadFailure(error);
  }
}

/** Read one row's payload. A byte limit opts into contained reads from signed locators. */
export function readEventPayload(workspace: string, event: EvidenceEvent, options: { readonly maxBytes: number; readonly localReadOnly?: boolean }): BoundedEventPayloadRead;
export function readEventPayload(workspace: string, event: EvidenceEvent): EventPayloadRead;
export function readEventPayload(workspace: string, event: EvidenceEvent, options?: { readonly maxBytes: number; readonly localReadOnly?: boolean }): EventPayloadRead | BoundedEventPayloadRead {
  if (event.payload_pruned === 1) {
    return { status: "pruned" };
  }
  if (options !== undefined) return readBoundedEventPayload(workspace, event, options.maxBytes, options.localReadOnly);
  if (protectedLedgerEnabled(workspace)) {
    const result = readBoundedEventPayload(workspace, event, loadOpsPolicy(workspace).opsPolicy.retention.maxBlobBytes);
    return result.status === "ok" || result.status === "pruned" ? result : { status: "missing", detail: result.reason };
  }
  if (event.payload_inline !== null && event.payload_inline !== undefined) {
    // P2-09: an encrypted inline payload is opened here, the one shared read path, under the row's AAD.
    try {
      return { status: "ok", bytes: Buffer.from(decryptField(workspace, event.payload_inline, inlinePayloadAad(event.id)), "utf8") };
    } catch (error: unknown) {
      return { status: "missing", detail: `inline payload of event ${event.id} could not be decrypted: ${error instanceof Error ? error.message : String(error)}` };
    }
  }
  const payloadPath = event.payload_path ?? event.canonical_payload_path ?? null;
  if (payloadPath === null) {
    // A row that names no payload but commits to the empty digest legitimately
    // has none; any other digest means the row promised bytes nothing stores.
    if (event.payload_sha256 === EMPTY_PAYLOAD_SHA256) {
      return { status: "ok", bytes: Buffer.alloc(0) };
    }
    return { status: "missing", detail: `event ${event.id} names no payload but commits to ${event.payload_sha256}` };
  }
  if (!pathExists(join(workspace, payloadPath))) {
    return { status: "missing", detail: `blob for event ${event.id} is gone (${payloadPath}) with no prune record` };
  }
  try {
    return { status: "ok", bytes: loadBlobPlaintext(workspace, payloadPath).bytes };
  } catch (error: unknown) {
    const reason = error instanceof Error ? error.message : String(error);
    return { status: "missing", detail: `blob for event ${event.id} could not be read: ${reason}` };
  }
}
