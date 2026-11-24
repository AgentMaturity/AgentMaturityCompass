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
import { loadBlobPlaintext } from "../storage/blobs/blobStore.js";
import { decryptField, inlinePayloadAad, isEncryptedField } from "../ledger/encryption/ledgerCipher.js";
import { pathExists } from "../utils/fs.js";
import { sha256Hex } from "../utils/hash.js";

const EMPTY_PAYLOAD_SHA256 = sha256Hex(Buffer.alloc(0));

/** The bytes of one row's payload, or the specific reason they are unavailable. */
export type EventPayloadRead =
  | { readonly status: "ok"; readonly bytes: Buffer }
  /** Lawfully deleted by retention. Not an alarm. */
  | { readonly status: "pruned" }
  /** Gone with no prune record, or unreadable. An alarm. */
  | { readonly status: "missing"; readonly detail: string };

/** Use signed locators and enforce the plaintext cap before trusting the bytes. */
function readBoundedEventPayload(workspace: string, event: EvidenceEvent, maxBytes: number): EventPayloadRead {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 0) return { status: "missing", detail: "Invalid payload size limit." };
  const inline = event.canonical_payload_inline ?? event.payload_inline;
  const path = event.canonical_payload_path ?? event.payload_path;
  try {
    let bytes: Buffer;
    if (inline !== null && inline !== undefined) {
      // The ledger's base64url ciphertext also carries a nonce, tag and key version.
      const encodedLimit = isEncryptedField(inline) ? Math.ceil(maxBytes * 4 / 3) + 128 : maxBytes;
      if (inline.length > encodedLimit || Buffer.byteLength(inline, "utf8") > encodedLimit) {
        return { status: "missing", detail: "Inline payload exceeds the size limit." };
      }
      bytes = Buffer.from(decryptField(workspace, inline, inlinePayloadAad(event.id)), "utf8");
    } else {
      bytes = path == null ? Buffer.alloc(0) : loadBlobPlaintext(workspace, path, maxBytes).bytes;
    }
    if (bytes.length > maxBytes) return { status: "missing", detail: "Payload exceeds the size limit." };
    if (sha256Hex(bytes) !== event.payload_sha256) return { status: "missing", detail: "Payload differs from its signed digest." };
    return { status: "ok", bytes };
  } catch {
    return { status: "missing", detail: "Payload is unavailable, unsafe to read or exceeds the size limit." };
  }
}

/** Read one row's payload. A byte limit opts into contained reads from signed locators. */
export function readEventPayload(workspace: string, event: EvidenceEvent, options?: { readonly maxBytes: number }): EventPayloadRead {
  if (event.payload_pruned === 1) {
    return { status: "pruned" };
  }
  if (options !== undefined) return readBoundedEventPayload(workspace, event, options.maxBytes);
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
