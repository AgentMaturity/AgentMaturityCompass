/**
 * `amc evidence-stores encrypt` (P2-09, named freeze exception): encrypts the inline payloads of rows written before
 * ledger encryption was switched on, in batched transactions, skipping values that are already `amcenc:`. Event hashes,
 * signatures and receipts are untouched, so the chain head before and after must be the same; the signed receipt says
 * so. Those rows hashed their plaintext, so recomputing their event hash needs the key (or a plaintext export) from now
 * on; rows written with encryption on hash their ciphertext and verify without it (ADR 018).
 */
import type Database from "better-sqlite3";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import type { KeyProvider, KeyRef } from "../../keys/provider.js";
import { loadOpsPolicy, verifyOpsPolicySignature } from "../../ops/policy.js";
import { buildRetentionProofIndex, listRetentionSegments } from "../../ops/retention/retentionArchive.js";
import { sha256Hex } from "../../utils/hash.js";
import { canonicalize } from "../../utils/json.js";
import { assertStorageAdmission } from "../../residency/checkEgress.js";
import { withDeletionGate } from "../../residency/deletionGate.js";
import { openLedger } from "../ledger.js";
import { verifySignedMigrationReceipt, writeSignedMigrationReceipt } from "../signedMigrationReceipt.js";
import { getActiveDataKey, readDataKeyFile, rotateDataKey } from "./dataKeys.js";
import { encryptField, hasSealedMetadata, inlinePayloadAad, isEncryptedField, openSealedMetadata, recomputeEventHash, sealMetadata } from "./ledgerCipher.js";
import { hasProtectedLedgerMarker, protectedLedgerEnabled } from "./protectedProfile.js";
import type { EvidenceEvent } from "../../types.js";
import { isLegacyLedgerBlob, sealLegacyBlob } from "./legacyBlob.js";
import { loadBlobPlaintext, maybeBlobIdFromPayloadPath } from "../../storage/blobs/blobStore.js";

export interface EncryptionMigrationReceipt {
  v: 1;
  kind: "ledger-encryption-migration";
  ts: number;
  keyVersion: number;
  rowsEncrypted: number;
  rowsSkipped: number;
  /** The newest row when the run began, and its event hash before and after the run. */
  headEventId: string | null;
  chainHeadBefore: string;
  chainHeadAfter: string;
}

type Row = EvidenceEvent & { rowid: number };

function sealRow(workspace: string, row: Row, db: Database.Database): { payload_inline: string | null; canonical_payload_inline: string | null } | null {
  const seal = (value: string | null) => value === null || isEncryptedField(value) ? value : encryptField(workspace, value, inlinePayloadAad(row.id), db);
  if (!(row.payload_inline !== null && !isEncryptedField(row.payload_inline)) && !(row.canonical_payload_inline !== null && !isEncryptedField(row.canonical_payload_inline))) return null;
  const payload = seal(row.payload_inline);
  // The two columns hold one ciphertext when they held one plaintext, as rows written with encryption on do.
  const canonical = row.canonical_payload_inline != null && row.canonical_payload_inline === row.payload_inline ? payload : seal(row.canonical_payload_inline ?? null);
  return { payload_inline: payload, canonical_payload_inline: canonical };
}

export async function encryptExistingLedger(workspace: string, opts: { provider?: KeyProvider; ref?: KeyRef; batchSize?: number; rotateKey?: boolean } = {}): Promise<{
  receipt: EncryptionMigrationReceipt; receiptPath: string;
}> {
  assertStorageAdmission(workspace);
  const protectedLedger = protectedLedgerEnabled(workspace);
  if (protectedLedger) {
    assertRetentionArchivesProtected(workspace);
    if (!hasProtectedLedgerMarker(workspace) && !verifyOpsPolicySignature(workspace).valid) {
      throw new Error("protected ledger requires a signed ops policy for activation");
    }
  } else if (loadOpsPolicy(workspace).opsPolicy.encryption.ledgerEncryptionEnabled !== true) {
    throw new Error("set opsPolicy.encryption.ledgerEncryptionEnabled: true (and re-sign the ops policy) before encrypting the ledger");
  }
  if (opts.rotateKey || readDataKeyFile(workspace) === null) await rotateDataKey(workspace, opts);
  const { keyVersion } = await getActiveDataKey(workspace, opts);
  if (protectedLedgerEnabled(workspace) !== protectedLedger) throw new Error("protected ledger profile changed during key resolution; retry migration");
  const ledger = openLedger(workspace);
  try {
    const db = ledger.db;
    // Overwritten plaintext pages are zeroed rather than left in free space.
    db.pragma("secure_delete = ON");
    const head = db.prepare("SELECT rowid, id, event_hash FROM evidence_events ORDER BY rowid DESC LIMIT 1").get() as { rowid: number; id: string; event_hash: string } | undefined;
    if (protectedLedger) {
      const maxBytes = loadOpsPolicy(workspace).opsPolicy.retention.maxBlobBytes;
      for (const row of ledger.getAllEvents()) {
        const path = row.canonical_payload_path ?? row.payload_path;
        if (!path || row.payload_pruned === 1) continue;
        if (!isLegacyLedgerBlob(path) && !maybeBlobIdFromPayloadPath(path)) throw new Error("protected migration refuses unmanaged payload path");
        if (isLegacyLedgerBlob(path)) {
          if (path.slice(-68, -4) !== row.payload_sha256) throw new Error("legacy blob locator does not match its signed digest");
          sealLegacyBlob(workspace, path, maxBytes);
        }
        if (sha256Hex(loadBlobPlaintext(workspace, path, maxBytes).bytes) !== row.payload_sha256) throw new Error("protected migration cannot authenticate blob payload");
      }
      for (const entry of readdirSync(join(workspace, ".amc", "blobs"))) {
        const path = join(".amc", "blobs", entry);
        if (isLegacyLedgerBlob(path)) sealLegacyBlob(workspace, path, maxBytes);
      }
    }
    const select = db.prepare(`SELECT rowid, * FROM evidence_events
      WHERE rowid > ? AND rowid <= ? ${protectedLedger ? "" : "AND (payload_inline IS NOT NULL OR canonical_payload_inline IS NOT NULL)"} ORDER BY rowid LIMIT ?`);
    const update = db.prepare("UPDATE evidence_events SET payload_inline = @payload_inline, canonical_payload_inline = @canonical_payload_inline, meta_json = @meta_json WHERE rowid = @rowid");
    let after = 0, rowsEncrypted = 0, rowsSkipped = 0;
    for (;;) {
      const rows = select.all(after, head?.rowid ?? 0, opts.batchSize ?? 500) as Row[];
      if (rows.length === 0) break;
      db.transaction(() => {
        for (const row of rows) {
          const sealed = sealRow(workspace, row, db);
          const meta_json = protectedLedger && !hasSealedMetadata(row.meta_json)
            ? JSON.stringify(sealMetadata(workspace, row.id, row.meta_json, db)) : row.meta_json;
          const fields = sealed ?? { payload_inline: row.payload_inline, canonical_payload_inline: row.canonical_payload_inline };
          if (protectedLedger) {
            openSealedMetadata(workspace, row.id, meta_json);
            const errors: string[] = [];
            if (recomputeEventHash(workspace, { ...row, ...fields, meta_json }, errors) !== row.event_hash || errors.length) {
              throw new Error(`cannot authenticate protected evidence row ${row.id}`);
            }
          }
          if (sealed === null && meta_json === row.meta_json) rowsSkipped += 1;
          else { update.run({ ...fields, meta_json, rowid: row.rowid }); rowsEncrypted += 1; }
        }
      })();
      after = rows.at(-1)!.rowid;
    }
    const checkpoint = () => {
      const [result] = db.pragma("wal_checkpoint(TRUNCATE)") as { busy: number; log: number; checkpointed: number }[];
      if (result?.busy !== 0 || result.log !== 0 || result.checkpointed !== 0) throw new Error("ledger WAL truncation did not complete");
    };
    if (protectedLedger) withDeletionGate({ workspace, executor: "ledger-encryption.truncate-wal", target: { kind: "evidence-payloads" } }, () => {
      checkpoint();
      db.exec("VACUUM");
      checkpoint();
    });
    else checkpoint();
    const headAfter = head ? (db.prepare("SELECT event_hash FROM evidence_events WHERE rowid = ?").get(head.rowid) as { event_hash: string }).event_hash : "GENESIS";
    const receipt: EncryptionMigrationReceipt = {
      v: 1, kind: "ledger-encryption-migration", ts: Date.now(), keyVersion, rowsEncrypted, rowsSkipped,
      headEventId: head?.id ?? null, chainHeadBefore: head?.event_hash ?? "GENESIS", chainHeadAfter: headAfter
    };
    if (receipt.chainHeadAfter !== receipt.chainHeadBefore) throw new Error("ledger encryption changed the chain head; restore the pre-migration backup");
    return { receipt, receiptPath: writeSignedMigrationReceipt(workspace, "ledger-encryption", `migration-${receipt.ts}.json`, receipt) };
  } finally {
    ledger.close();
  }
}

export function verifyEncryptionReceipt(workspace: string, path: string): boolean {
  return verifySignedMigrationReceipt(workspace, path);
}

function assertRetentionArchivesProtected(workspace: string): void {
  if (listRetentionSegments(workspace).length === 0) return;
  const proofs = buildRetentionProofIndex(workspace);
  if (!proofs.ok) throw new Error("ledger encryption cannot verify existing retention archives");
  for (const { event } of proofs.archivedEvents.values()) {
    if (!hasSealedMetadata(event.meta_json)
      || [event.payload_inline, event.canonical_payload_inline].some(value => value != null && !isEncryptedField(value))) {
      throw new Error("ledger encryption refuses a plaintext retention archive: archive migration needs an approved design");
    }
  }
}
