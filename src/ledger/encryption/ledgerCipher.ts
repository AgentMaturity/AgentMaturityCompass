/**
 * Field encryption for ledger rows (P2-09, ADR 018 option A): AES-256-GCM, the blob envelope's pattern, with AAD binding
 * the table, the row id, the column and the key version, so a ciphertext moved to another row or column fails to open.
 *
 *   amcenc:v1:{keyVersion}:{nonce}:{ciphertext}:{tag}      (nonce, ciphertext and tag in base64url)
 *
 * The stored ciphertext is what the event hash covers (src/ledger/ledger.ts), so the chain and its signatures verify
 * without any key; `payload_sha256` (over the plaintext) is checked only by a holder of the key or of a plaintext export.
 */
import type Database from "better-sqlite3";
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { KeyProviderError } from "../../keys/provider.js";
import type { EvidenceEvent } from "../../types.js";
import { sha256Hex } from "../../utils/hash.js";
import { canonicalMetadataForHash } from "../eventHash.js";
import { dataKeySync } from "./dataKeys.js";
import { knownRight, rememberRight, rowMark, rowMetadata } from "./sameRow.js";

const LEDGER_CIPHER_PREFIX = "amcenc:v1:";
export const PROTECTED_META_FIELD = "__amcProtectedMetaV1";
const QUERY_META_FIELDS = new Set([
  "acceptedEventId", "agentId", "agent_id", "auditType", "breakGlassId", "decision", "planId", "questionId",
  "ranArm", "receipt_id", "severity", "source", "subjectId", "trustTier", "versionDigest"
]);

export interface LedgerAad { table: string; rowId: string; column: string }

const aadBytes = (aad: LedgerAad, keyVersion: number) => Buffer.from(`${aad.table}:${aad.rowId}:${aad.column}:${keyVersion}`, "utf8");

export function isEncryptedField(value: string | null | undefined): value is string {
  return typeof value === "string" && value.startsWith(LEDGER_CIPHER_PREFIX);
}

const floors = new WeakMap<Database.Database, number>();

/** The highest key version among the ledger's inline ciphertexts, read once per connection and kept current here. */
function ciphertextFloor(db: Database.Database): number {
  const known = floors.get(db);
  if (known !== undefined) return known;
  // ponytail: one full scan per connection; keep a max-version column or index if ledgers grow past what that allows.
  const row = db.prepare(`SELECT MAX(CAST(substr(v, 11, instr(substr(v, 11), ':') - 1) AS INTEGER)) AS version FROM (
    SELECT COALESCE(canonical_payload_inline, payload_inline) AS v FROM evidence_events
    UNION ALL SELECT CASE WHEN json_valid(meta_json) THEN json_extract(meta_json, '$.${PROTECTED_META_FIELD}') END FROM evidence_events
  ) WHERE v LIKE '${LEDGER_CIPHER_PREFIX}%'`).get() as { version: number | null };
  floors.set(db, row.version ?? 0);
  return row.version ?? 0;
}

/**
 * Encrypts under the workspace's active data key. A KeyProviderError (key unavailable) propagates: nothing is written.
 * With `db`, a key version older than one the ledger already holds is refused (a rolled-back key file).
 */
export function encryptField(workspace: string, plain: string, aad: LedgerAad, db?: Database.Database): string {
  const { keyVersion, key } = dataKeySync(workspace);
  if (db !== undefined) {
    const floor = ciphertextFloor(db);
    if (keyVersion < floor) throw new KeyProviderError("KEY_PROVIDER_KEY_REFUSED", "file", `ledger data key version ${keyVersion} is older than version ${floor} already in the ledger`);
    floors.set(db, keyVersion);
  }
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, nonce);
  cipher.setAAD(aadBytes(aad, keyVersion));
  const body = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  return `${LEDGER_CIPHER_PREFIX}${keyVersion}:${nonce.toString("base64url")}:${body.toString("base64url")}:${cipher.getAuthTag().toString("base64url")}`;
}

/** Thrown when a value is not an authentic ciphertext for this row and column (as opposed to a key being unavailable). */
export class LedgerFieldAuthError extends Error {
  constructor(aad: LedgerAad, cause?: unknown) {
    super(`ledger field ${aad.table}.${aad.column} of row ${aad.rowId} failed authentication`, { cause });
    this.name = "LedgerFieldAuthError";
  }
}

/** The plaintext of `value`; a value without the prefix is returned as is (rows written before encryption). */
export function decryptField(workspace: string, value: string, aad: LedgerAad, localReadOnly = false): string {
  if (!isEncryptedField(value)) return value;
  const parts = value.slice(LEDGER_CIPHER_PREFIX.length).split(":");
  const keyVersion = Number(parts[0]);
  if (parts.length !== 4 || !Number.isInteger(keyVersion) || keyVersion < 1) throw new LedgerFieldAuthError(aad);
  const { key } = dataKeySync(workspace, keyVersion, localReadOnly);
  try {
    const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(parts[1]!, "base64url"));
    decipher.setAAD(aadBytes(aad, keyVersion));
    decipher.setAuthTag(Buffer.from(parts[3]!, "base64url"));
    return Buffer.concat([decipher.update(Buffer.from(parts[2]!, "base64url")), decipher.final()]).toString("utf8");
  } catch (error) {
    throw new LedgerFieldAuthError(aad, error);
  }
}

/** The AAD of an evidence row's inline payload; `canonical_payload_inline` holds the same ciphertext. */
export const inlinePayloadAad = (eventId: string): LedgerAad => ({ table: "evidence_events", rowId: eventId, column: "payload_inline" });

const metadataAad = (rowId: string): LedgerAad => ({ table: "evidence_events", rowId, column: "meta_json" });

function metadataObject(json: string): Record<string, unknown> { return assertObject(JSON.parse(json)); }

function assertObject(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("invalid evidence metadata");
  return value as Record<string, unknown>;
}

function queryMetadata(meta: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(meta).filter(([key, value]) => {
    if (QUERY_META_FIELDS.has(key)) return typeof value === "string" && /^[A-Za-z0-9_.:/-]{1,256}$/.test(value);
    if (key === "checkpointSequence") return Number.isSafeInteger(value);
    if (key === "receipt_sha256" || key === "bodySha256") return typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
    if (key === "receipt") return typeof value === "string" && /^[A-Za-z0-9_.=-]+$/.test(value);
    if (key !== "amcKeyDelegation" && key !== "amcReceiptAuthority") return false;
    if (!value || typeof value !== "object") return false;
    const sequence = key === "amcKeyDelegation" ? "useSequence" : "epoch";
    const marker = value as Record<string, unknown>;
    return Object.keys(marker).length === 2 && Number.isSafeInteger(marker[sequence])
      && typeof marker.sha256 === "string" && /^[a-f0-9]{64}$/.test(marker.sha256);
  }));
}

export function hasSealedMetadata(metaJson: string): boolean {
  return Object.hasOwn(metadataObject(metaJson), PROTECTED_META_FIELD);
}

export function sealMetadata(workspace: string, id: string, metaJson: string, db: Database.Database): Record<string, unknown> {
  const meta = metadataObject(metaJson);
  if (Object.hasOwn(meta, PROTECTED_META_FIELD)) throw new Error("protected evidence metadata field is reserved");
  return { ...queryMetadata(meta), [PROTECTED_META_FIELD]: encryptField(workspace, metaJson, metadataAad(id), db) };
}

export function openSealedMetadata(workspace: string, id: string, metaJson: string, localReadOnly = false): string {
  const { [PROTECTED_META_FIELD]: envelope, ...clear } = metadataObject(metaJson);
  if (typeof envelope !== "string" || !isEncryptedField(envelope)) throw new LedgerFieldAuthError(metadataAad(id));
  const plain = decryptField(workspace, envelope, metadataAad(id), localReadOnly);
  const projected = queryMetadata(metadataObject(plain));
  // Receipts for new events are minted after the event hash; the receipt verifier checks those separately.
  for (const key of ["receipt", "receipt_sha256"]) {
    if (!Object.hasOwn(projected, key)) delete clear[key];
  }
  if (JSON.stringify(clear) !== JSON.stringify(projected)) throw new LedgerFieldAuthError(metadataAad(id));
  return plain;
}

/** The stored bytes cannot be an object, even before checking for an encrypted wrapper. */
export class MalformedStoredMetadata extends Error {
  constructor(cause: unknown) {
    super("A persisted event has malformed metadata.", { cause });
    this.name = "MalformedStoredMetadata";
  }
}

/** Rows as they were read whose metadata was parsed already and is not encrypted. */
const clearRows = new WeakMap<object, string>();

export function openedMetadataJson(workspace: string, row: Pick<EvidenceEvent, "id" | "meta_json">, localReadOnly = false): string {
  if (clearRows.get(row) === row.meta_json) return row.meta_json;
  let sealed: boolean;
  try {
    sealed = Object.hasOwn(assertObject(rowMetadata(row)), PROTECTED_META_FIELD);
  } catch (cause) {
    throw new MalformedStoredMetadata(cause);
  }
  if (sealed) return openSealedMetadata(workspace, row.id, row.meta_json, localReadOnly);
  clearRows.set(row, row.meta_json);
  return row.meta_json;
}

export function evidenceWithOpenedMetadata(workspace: string, row: EvidenceEvent, localReadOnly = false): EvidenceEvent {
  const metadata = openedMetadataJson(workspace, row, localReadOnly);
  return metadata === row.meta_json ? row : { ...row, meta_json: metadata };
}

/** Keep malformed outer bytes for the verifier to reject with its per-event diagnostic. Authentication errors propagate. */
export function evidenceForSessionVerification(workspace: string, row: EvidenceEvent, localReadOnly = false): EvidenceEvent {
  try {
    return evidenceWithOpenedMetadata(workspace, row, localReadOnly);
  } catch (error) {
    if (error instanceof MalformedStoredMetadata) return row;
    throw error;
  }
}

/**
 * Decrypts an evidence row's inline payload, or null only when the key is genuinely out of reach here: the provider
 * could not be reached or the vault is locked (KEY_PROVIDER_UNAVAILABLE). A missing or rolled-back key file, a key
 * version the signed file does not hold, a refused key or a ciphertext that does not open all throw.
 */
export function inlinePlaintextOrNull(workspace: string, eventId: string, value: string, localReadOnly = false): string | null {
  try {
    return decryptField(workspace, value, inlinePayloadAad(eventId), localReadOnly);
  } catch (error) {
    if (error instanceof KeyProviderError && error.code === "KEY_PROVIDER_UNAVAILABLE") return null;
    throw error;
  }
}

/**
 * Recomputes an evidence row's event hash. Rows written with encryption on hash their stored ciphertext, so no key is
 * needed. Rows encrypted later by `amc evidence-stores encrypt` hashed their plaintext; for those the key is needed, and
 * without it the mismatch is reported with that reason.
 */
export function recomputeEventHash(workspace: string | null, event: EvidenceEvent, errors: string[], localReadOnly = false): string {
  const inline = event.canonical_payload_inline ?? event.payload_inline;
  const hashWith = (payloadInline: string | null, metaJson = event.meta_json) => sha256Hex(`${event.prev_event_hash}${canonicalMetadataForHash({
    id: event.id, ts: event.ts, sessionId: event.session_id, runtime: event.runtime, eventType: event.event_type,
    payloadPath: event.canonical_payload_path ?? event.payload_path, payloadInline, metaJson
  })}${event.payload_sha256}`);
  const mark = rowMark(event);
  const known = knownRight(mark);
  if (known !== undefined) {
    if (known) clearRows.set(event, event.meta_json);
    return event.event_hash;
  }
  const stored = hashWith(inline ?? null);
  // Only a row that needs no key is remembered. A row that a key has to open first is calculated each time.
  if (stored === event.event_hash) {
    let clear = false;
    try { clear = !hasSealedMetadata(event.meta_json); } catch { /* The reader of the metadata refuses it. */ }
    if (clear) clearRows.set(event, event.meta_json);
    rememberRight(mark, clear);
    return stored;
  }
  try {
    const sealedMeta = hasSealedMetadata(event.meta_json);
    if (!sealedMeta && !isEncryptedField(inline)) return stored;
    const meta = workspace !== null && sealedMeta ? openSealedMetadata(workspace, event.id, event.meta_json, localReadOnly) : event.meta_json;
    const withMeta = hashWith(inline ?? null, meta);
    if (withMeta === event.event_hash) return withMeta;
    const plain = workspace !== null && isEncryptedField(inline) ? inlinePlaintextOrNull(workspace, event.id, inline, localReadOnly) : null;
    if (plain !== null) {
      const withInline = hashWith(plain);
      return withInline === event.event_hash ? withInline : hashWith(plain, meta);
    }
    if (workspace === null || isEncryptedField(inline)) {
      errors.push(`Event ${event.id} event_hash mismatch over its stored ciphertext; a row encrypted after hashing needs the ledger key or a plaintext export to verify`);
    }
    return stored;
  } catch {
    return stored;
  }
}
