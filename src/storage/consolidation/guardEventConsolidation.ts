/**
 * Moving guard events out of their own database and into the evidence store.
 *
 * `.amc/guard_events.sqlite` is one of nine stores that sit outside
 * `evidence.sqlite`. Being outside it is not a filing detail: every ops engine
 * opens a workspace through `openLedger()`, so retention, vacuum, backup and
 * integrity verification all reach exactly one file. Guard events reached
 * 87,667 rows with no prune path of any kind, and nobody had to make a mistake
 * for that to happen — it followed from the second file existing.
 *
 * The migration is staged, and deliberately never one-way:
 *
 *   DUAL_WRITE (default)  every event is written to both stores. The legacy
 *                         file remains authoritative for reads, so this stage
 *                         cannot change any answer.
 *   verify parity         `compareGuardEventStores` reports whether the two
 *                         hold the same rows, by id and by content fingerprint.
 *   CUTOVER               reads and writes use the evidence store. The legacy
 *                         file is left in place, untouched and complete, so
 *                         reverting is a setting change rather than a restore.
 *
 * The stage is read from AMC_GUARD_EVENTS_STAGE when it names a stage (an
 * operator override, in both directions). Otherwise a workspace is CUTOVER once
 * `amc evidence-stores cutover` recorded `.amc/guard-events-stage.json`, which
 * it writes only on identical parity (P2-09c), and DUAL_WRITE before that. It
 * never flips on upgrade: a consolidation that did would be a one-way
 * migration wearing a staged migration's clothes.
 */
import Database from "better-sqlite3";
import { lstatSync } from "node:fs";
import { join, resolve } from "node:path";
import { decryptField, encryptField, isEncryptedField } from "../../ledger/encryption/ledgerCipher.js";
import { protectedLedgerEnabled } from "../../ledger/encryption/protectedProfile.js";
import { openLedger } from "../../ledger/ledger.js";
import { getSigningKey, signHexDigest, verifyHexDigestAny } from "../../crypto/keys.js";
import { getPurposeKeyHistory } from "../../keys/signingKeys.js";
import { verifyGuardDecisionReceipt } from "../../enforce/evidenceEmitter.js";
import { assertStorageAdmission } from "../../residency/checkEgress.js";
import { DeletionDenied, withDeletionGate } from "../../residency/deletionGate.js";
import { readContainedOrNull } from "../../utils/containedFs.js";
import { writeFileAtomic } from "../../utils/fs.js";
import { sha256Hex } from "../../utils/hash.js";
import { canonicalize } from "../../utils/json.js";

export type ConsolidationStage = "DUAL_WRITE" | "CUTOVER" | "PROTECTED_PENDING";

export interface GuardEventRow {
  id: string;
  agent_id: string;
  module_code: string;
  decision: string;
  reason: string;
  severity: string;
  meta_json: string | null;
  created_at: string;
  prev_hash: string | null;
  event_hash: string | null;
}

export interface StoreComparison {
  /** True only when both stores hold the same ids with the same content. */
  identical: boolean;
  legacyRows: number;
  consolidatedRows: number;
  /** Ids present in the legacy store but not the evidence store. */
  missingFromConsolidated: string[];
  /** Ids present in the evidence store but not the legacy store. */
  missingFromLegacy: string[];
  /** Ids present in both whose contents differ. */
  divergent: string[];
}

/** The per-workspace record that guard events cut over, written only after identical parity (P2-09c). */
export function guardEventStagePath(workspace: string): string {
  return join(workspace, ".amc", "guard-events-stage.json");
}

/** AMC_GUARD_EVENTS_STAGE when it names a stage; else CUTOVER once this workspace recorded it; else DUAL_WRITE. */
const stageFile = ".amc/guard-events-stage.json";

export function protectedGuardCutoverRecorded(workspace: string): boolean {
  const bytes = readContainedOrNull(workspace, stageFile, 64 * 1024);
  if (bytes === null) return false;
  const signed = JSON.parse(bytes.toString("utf8"));
  return signed.receipt?.v === 2 && signed.receipt.stage === "CUTOVER" && typeof signed.signature === "string"
    && verifyHexDigestAny(sha256Hex(canonicalize(signed.receipt)), signed.signature, getPurposeKeyHistory(workspace, "config-signature"));
}

export function currentStage(workspace?: string): ConsolidationStage {
  if (workspace !== undefined && protectedLedgerEnabled(workspace)) {
    return protectedGuardCutoverRecorded(workspace) ? "CUTOVER" : "PROTECTED_PENDING";
  }
  const configured = process.env["AMC_GUARD_EVENTS_STAGE"];
  if (configured === "CUTOVER" || configured === "DUAL_WRITE") return configured;
  return workspace !== undefined && lstatSync(guardEventStagePath(workspace), { throwIfNoEntry: false }) ? "CUTOVER" : "DUAL_WRITE";
}

/**
 * Records CUTOVER for this workspace, refused unless the two stores are identical. The legacy file is not touched, so
 * reverting is deleting the record or setting AMC_GUARD_EVENTS_STAGE=DUAL_WRITE.
 */
export function cutOverGuardEvents(params: { workspace: string; legacyDbPath: string }): { cutOver: boolean; comparison: StoreComparison } {
  const { workspace } = params;
  const protectedProfile = protectedLedgerEnabled(workspace);
  if (protectedProfile && protectedGuardCutoverRecorded(workspace)) throw new Error("protected guard cutover is already recorded");
  const legacy = readLegacyRows(params);
  const ledger = openLedger(workspace, { readonly: true });
  let consolidated: GuardEventRow[];
  try { consolidated = readGuardRows(ledger.db).map(row => openGuardRow(workspace, row, false)); }
  finally { ledger.close(); }
  const comparison = compareRows(legacy, consolidated);
  if (!comparison.identical) return { cutOver: false, comparison };
  assertStorageAdmission(workspace);
  const receipt = { v: protectedProfile ? 2 : 1, stage: "CUTOVER", ts: Date.now(),
    legacyRows: comparison.legacyRows, consolidatedRows: comparison.consolidatedRows };
  const marker = protectedProfile ? {
    receipt: { ...receipt, head: consolidated.filter(row => row.event_hash).at(-1)?.event_hash ?? null },
    signature: ""
  } : null;
  if (marker) {
    if (!verifyGuardRows(legacy, workspace).ok || !verifyGuardRows(consolidated, workspace).ok) throw new Error("guard cutover refuses a broken guard chain or receipt");
    sealStoredGuardRows(workspace, consolidated);
    marker.signature = signHexDigest(sha256Hex(canonicalize(marker.receipt)), getSigningKey(workspace, "config-signature"));
  }
  writeFileAtomic(guardEventStagePath(workspace), JSON.stringify(marker ?? receipt, null, 2), marker ? 0o600 : 0o644);
  return { cutOver: true, comparison };
}

/**
 * Under CUTOVER, prunes the frozen legacy file with the same cutoff as the evidence store, through the hold-aware
 * deletion gate, so retention reaches every copy. Reverting to DUAL_WRITE still works for rows inside the window.
 */
export function pruneLegacyGuardEvents(workspace: string, beforeIso: string): number {
  const legacyDbPath = join(workspace, ".amc", "guard_events.sqlite");
  if (protectedLedgerEnabled(workspace) || !Number.isFinite(Date.parse(beforeIso)) || !lstatSync(legacyDbPath, { throwIfNoEntry: false })) return 0;
  assertStorageAdmission(workspace);
  const db = new Database(legacyDbPath);
  try {
    const result = withDeletionGate({ workspace, executor: "guard-events.prune-legacy", target: { kind: "guard-events", before: new Date(beforeIso).toISOString() } },
      () => db.prepare("DELETE FROM amc_guard_events WHERE created_at < ?").run(beforeIso));
    return Number(result.changes ?? 0);
  } finally {
    db.close();
  }
}

/**
 * Under DUAL_WRITE, prunes the evidence store's copy as `pruneGuardEvents` prunes the legacy file, through the same
 * hold-aware deletion gate (P2-01), so both stores stay in parity and the copy is no longer something nothing prunes.
 */
export function pruneConsolidatedGuardEvents(workspace: string, beforeIso: string): number {
  if (protectedLedgerEnabled(workspace) || !Number.isFinite(Date.parse(beforeIso))) return 0;
  const ledger = openLedger(workspace);
  try {
    const result = withDeletionGate({ workspace, executor: "guard-events.prune-consolidated", target: { kind: "guard-events", before: new Date(beforeIso).toISOString() } },
      () => ledger.db.prepare("DELETE FROM amc_guard_events WHERE created_at < ?").run(beforeIso));
    return Number(result.changes ?? 0);
  } finally {
    ledger.close();
  }
}

export function openGuardRow(workspace: string, row: GuardEventRow, requireSealed: boolean): GuardEventRow {
  const open = (column: "reason" | "meta_json", value: string) => {
    if (requireSealed && !isEncryptedField(value)) throw new Error("unprotected guard event content");
    return decryptField(workspace, value, { table: "amc_guard_events", rowId: row.id, column }, true);
  };
  return { ...row, reason: open("reason", row.reason), meta_json: row.meta_json === null ? null : open("meta_json", row.meta_json) };
}

export function sealGuardRow(workspace: string, row: GuardEventRow, db: Database.Database): GuardEventRow {
  const seal = (column: "reason" | "meta_json", value: string) =>
    encryptField(workspace, value, { table: "amc_guard_events", rowId: row.id, column }, db);
  return { ...row, reason: seal("reason", row.reason), meta_json: row.meta_json === null ? null : seal("meta_json", row.meta_json) };
}

function sealStoredGuardRows(workspace: string, expected: GuardEventRow[]): void {
  const ledger = openLedger(workspace);
  try {
    withDeletionGate({ workspace, executor: "guard-events.seal-cutover", target: { kind: "guard-events" } }, () => {
      const update = ledger.db.prepare("UPDATE amc_guard_events SET reason = @reason, meta_json = @meta_json WHERE id = @id");
      ledger.db.transaction(() => {
        const stored = readGuardRows(ledger.db);
        const decoded = stored.map(row => openGuardRow(workspace, row, false));
        if (canonicalize(decoded) !== canonicalize(expected)) throw new Error("guard stores changed during cutover");
        for (const [i, row] of stored.entries()) {
          if (!isEncryptedField(row.reason) || (row.meta_json !== null && !isEncryptedField(row.meta_json))) {
            update.run(sealGuardRow(workspace, decoded[i]!, ledger.db));
          }
        }
      }).immediate();
      const checkpoint = () => {
        const [result] = ledger.db.pragma("wal_checkpoint(TRUNCATE)") as { busy: number; log: number; checkpointed: number }[];
        if (result?.busy !== 0 || result.log !== 0 || result.checkpointed !== 0) throw new Error("guard cutover WAL truncation did not complete");
      };
      checkpoint();
      ledger.db.exec("VACUUM");
      checkpoint();
    });
  } finally { ledger.close(); }
}

export const GUARD_CHAIN_GENESIS = "GENESIS_GUARD_EVENTS";

export function guardEventHash(row: GuardEventRow): string {
  return sha256Hex(JSON.stringify({ id: row.id, agentId: row.agent_id, moduleCode: row.module_code,
    decision: row.decision, reason: row.reason, severity: row.severity, metaJson: row.meta_json,
    createdAt: row.created_at, prevHash: row.prev_hash ?? GUARD_CHAIN_GENESIS }));
}

export function verifyGuardRows(rows: GuardEventRow[], workspace?: string) {
  let chained = 0, unchained = 0, expectedPrev: string | null = null;
  for (const row of rows) {
    if (workspace !== undefined && row.meta_json !== null) {
      const receipt = JSON.parse(row.meta_json)?.guardDecisionReceipt;
      if (receipt !== undefined && !verifyGuardDecisionReceipt(receipt, { workspace }).ok) {
        return { ok: false, chained, unchained, brokenAt: row.id };
      }
    }
    if (!row.event_hash) { unchained++; continue; }
    if (guardEventHash(row) !== row.event_hash || (expectedPrev !== null && row.prev_hash !== expectedPrev)) {
      return { ok: false, chained, unchained, brokenAt: row.id };
    }
    expectedPrev = row.event_hash;
    chained++;
  }
  return { ok: true, chained, unchained, brokenAt: null };
}

export function pruneProtectedGuardEvents(workspace: string, beforeIso: string): number {
  if (currentStage(workspace) !== "CUTOVER") throw new Error("protected guard cutover is required before pruning");
  const ledger = openLedger(workspace);
  try {
    return withDeletionGate({ workspace, executor: "guard-events.prune-protected", target: { kind: "guard-events", before: beforeIso } }, () =>
      ledger.db.transaction(() => {
        const rows = readGuardRows(ledger.db).map(row => openGuardRow(workspace, row, true));
        if (!verifyGuardRows(rows, workspace).ok) throw new Error("protected guard prune refuses a broken guard chain or receipt");
        const anchor = rows.filter(row => row.event_hash).at(-1)?.id;
        const remove = ledger.db.prepare("DELETE FROM amc_guard_events WHERE id = ?");
        let count = 0;
        for (const row of rows) {
          if (row.id === anchor || row.created_at >= beforeIso) break;
          count += remove.run(row.id).changes;
        }
        return count;
      }).immediate());
  } catch (error) {
    if (error instanceof DeletionDenied) return 0;
    throw error;
  } finally { ledger.close(); }
}

/**
 * A stable fingerprint of one row's content.
 *
 * Compares what the row says, not where it sits: rowid and insertion order
 * differ between the two stores for reasons that carry no meaning, and a parity
 * check that flagged those would report drift on every healthy workspace.
 */
export function guardEventFingerprint(row: GuardEventRow): string {
  return sha256Hex(JSON.stringify([
      row.id,
      row.agent_id,
      row.module_code,
      row.decision,
      row.reason,
      row.severity,
      row.meta_json,
      row.created_at,
      row.prev_hash,
      row.event_hash
  ]));
}

export function readGuardRows(db: Database.Database): GuardEventRow[] {
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'amc_guard_events'").get()) return [];
  return (db.prepare("SELECT * FROM amc_guard_events ORDER BY created_at, rowid").all() as GuardEventRow[])
    .map(row => ({ ...row, prev_hash: row.prev_hash ?? null, event_hash: row.event_hash ?? null }));
}

function readLegacyRows(params: { workspace: string; legacyDbPath: string }): GuardEventRow[] {
  if (!params.workspace.trim()) throw new Error("guard operations require an explicit workspace");
  if (protectedLedgerEnabled(params.workspace) && resolve(params.legacyDbPath) !== join(resolve(params.workspace), ".amc", "guard_events.sqlite")) {
    throw new Error("protected guard operations require the owning workspace's legacy store");
  }
  const stat = lstatSync(params.legacyDbPath, { throwIfNoEntry: false });
  if (!stat) return [];
  if (!stat.isFile()) throw new Error("legacy guard store is not a regular file");
  const db = new Database(params.legacyDbPath, { readonly: true, fileMustExist: true });
  try { return readGuardRows(db); } finally { db.close(); }
}

/**
 * Reports whether the two stores agree.
 *
 * This is the gate between DUAL_WRITE and CUTOVER, so it must be able to fail:
 * a comparison that cannot report a difference is not evidence that there is
 * none.
 */
export function compareGuardEventStores(params: {
  workspace: string;
  legacyDbPath: string;
}): StoreComparison {
  const legacy = readLegacyRows(params);
  const ledger = openLedger(params.workspace, { readonly: true });
  try {
    return compareRows(legacy, readGuardRows(ledger.db).map(row => openGuardRow(params.workspace, row, false)));
  } finally {
    ledger.close();
  }
}

function compareRows(legacy: GuardEventRow[], consolidated: GuardEventRow[]): StoreComparison {
  const legacyById = new Map(legacy.map((row) => [row.id, guardEventFingerprint(row)]));
  const consolidatedById = new Map(consolidated.map((row) => [row.id, guardEventFingerprint(row)]));

  const missingFromConsolidated: string[] = [];
  const divergent: string[] = [];
  for (const [id, fingerprint] of legacyById) {
    const other = consolidatedById.get(id);
    if (other === undefined) missingFromConsolidated.push(id);
    else if (other !== fingerprint) divergent.push(id);
  }
  const missingFromLegacy = [...consolidatedById.keys()].filter((id) => !legacyById.has(id));

  return {
    identical:
      missingFromConsolidated.length === 0 && missingFromLegacy.length === 0 && divergent.length === 0,
    legacyRows: legacy.length,
    consolidatedRows: consolidated.length,
    missingFromConsolidated,
    missingFromLegacy,
    divergent
  };
}

/**
 * Copies rows the evidence store is missing.
 *
 * Needed because dual-write only covers events written after it was switched
 * on; a workspace with existing history would otherwise never reach parity and
 * could never be cut over. Copying is additive and idempotent — it inserts
 * what is absent and rewrites nothing — so running it twice is harmless and
 * running it never touches the legacy file.
 */
export function backfillGuardEvents(params: { workspace: string; legacyDbPath: string }): {
  copied: number;
} {
  const protectedProfile = protectedLedgerEnabled(params.workspace);
  if (protectedProfile && protectedGuardCutoverRecorded(params.workspace)) throw new Error("protected guard backfill is only available before cutover");
  const legacy = readLegacyRows(params);
  if (legacy.length === 0) return { copied: 0 };

  const ledger = openLedger(params.workspace);
  try {
    const insert = ledger.db.prepare(`
      INSERT OR IGNORE INTO amc_guard_events
        (id, agent_id, module_code, decision, reason, severity, meta_json, created_at, prev_hash, event_hash)
      VALUES (@id, @agent_id, @module_code, @decision, @reason, @severity, @meta_json, @created_at, @prev_hash, @event_hash)
    `);
    let copied = 0;
    const tx = ledger.db.transaction((rows: GuardEventRow[]) => {
      for (const row of rows) {
        copied += insert.run(protectedProfile ? sealGuardRow(params.workspace, row, ledger.db) : row).changes;
      }
    });
    tx(legacy);
    return { copied };
  } finally {
    ledger.close();
  }
}

/**
 * Writes one guard event into the evidence store.
 *
 * Never throws. The emitter it is called from sits on the guard decision path
 * and documents that it never throws — a consolidation that could take down
 * enforcement would be a worse failure than the duplication it removes. A write
 * that fails here leaves the legacy store authoritative, which is the state
 * this stage already assumes, and the boolean lets the caller record that the
 * two have drifted rather than assume they have not.
 */
export function writeConsolidatedGuardEvent(workspace: string, row: GuardEventRow): boolean {
  try {
    if (protectedLedgerEnabled(workspace)) return false;
    const ledger = openLedger(workspace);
    try {
      ledger.db
        .prepare(`
          INSERT OR IGNORE INTO amc_guard_events
            (id, agent_id, module_code, decision, reason, severity, meta_json, created_at, prev_hash, event_hash)
          VALUES (@id, @agent_id, @module_code, @decision, @reason, @severity, @meta_json, @created_at, @prev_hash, @event_hash)
        `)
        .run(row);
      return true;
    } finally {
      ledger.close();
    }
  } catch {
    return false;
  }
}
