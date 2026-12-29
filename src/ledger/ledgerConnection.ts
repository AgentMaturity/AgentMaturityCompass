import { earlierCommandStore, readsEarlierWorkspace, withUpdateNotice } from "../setup/updateNotice.js";
import { AsyncLocalStorage } from "node:async_hooks";
import Database from "better-sqlite3";
import { existsSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { ensureSigningKeys } from "../crypto/keys.js";
import { assertNoRestore, withWriterAdmission } from "../lifecycle/restoreLock.js";
import { getOrCreateSqlitePool, type SqliteConnectionLease } from "../storage/sqlitePool.js";
import { containedExists } from "../utils/containedFs.js";
import { ensureDir } from "../utils/fs.js";
import { ledgerFullFsync, ledgerSynchronousMode } from "./ledgerDurability.js";
import { reconcileLegacyMigrationState, runMigrations } from "./ledgerSchema.js";
import { assertStorageAdmission, checkStorageForCopy } from "../residency/checkEgress.js";
import { pinProtectedLedger } from "./encryption/protectedProfile.js";

function ledgerPoolSize(): number {
  const raw = process.env.AMC_LEDGER_SQLITE_POOL_SIZE ?? process.env.AMC_SQLITE_POOL_SIZE;
  const parsed = raw ? Number.parseInt(raw, 10) : Number.NaN;
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 4;
}

/**
 * The store for rows written under AMC_NO_SIGN=1 (P0-27 F2), relative to the workspace. Unsigned rows in
 * `.amc/evidence.sqlite` made every later signed reader of the workspace chain (budget admission among them) fail, so
 * they live apart. Signed readers never open it, and it is refused unless AMC_NO_SIGN=1, so signed evidence cannot be
 * diverted into it.
 */
export const UNSIGNED_EVIDENCE_STORE = ".amc/unsigned/evidence.sqlite";
export type LedgerStore = "unsigned";
/** The store an evidence writer opens (P0-55): the unsigned one under AMC_NO_SIGN=1, so no unsigned row reaches `.amc/evidence.sqlite`. */
export const writerStore = (): { store?: LedgerStore } => process.env.AMC_NO_SIGN === "1" ? { store: "unsigned" } : {};

const readSnapshot = new AsyncLocalStorage<{ workspace: string; dbPath: string | null }>();

/** Keep workspace-bound checks on the original identity while every SQLite read uses the private copy. */
export function withReadOnlyLedgerSnapshot<T>(workspace: string, dbPath: string | null, operation: () => T): T {
  return readSnapshot.run({ workspace: resolve(workspace), dbPath }, operation);
}

/** Owns connection setup so evidence readers cannot accidentally initialize writers. */
export type LedgerOpenOptions = { readonly?: boolean; store?: LedgerStore; existingOnly?: boolean };

function configureWriter(db: Database.Database, workspace: string): void {
  db.pragma("journal_mode = WAL");
  db.pragma("foreign_keys = ON");
  db.pragma("busy_timeout = 5000");
  db.pragma(`synchronous = ${ledgerSynchronousMode()}`);
  db.pragma(`fullfsync = ${ledgerFullFsync(workspace) ? 1 : 0}`);
}

const noRecord = (workspace: string, dbPath: string): Error =>
  new Error(`This folder has no record: ${relative(workspace, dbPath)} is not there. If somebody moved it, put it back and try again.`);

/** Direct history checks use the same records as the command, including committed rows still in its log. */
export function openEvidenceReader(workspace: string, timeout = 5000): Database.Database {
  return readsEarlierWorkspace(workspace) ? earlierCommandStore(workspace, false)
    : new Database(join(workspace, ".amc/evidence.sqlite"), { readonly: true, fileMustExist: true, timeout });
}

export function openLedgerConnection(
  workspace: string,
  options: LedgerOpenOptions & { unsignedSignatures: boolean }
): { db: Database.Database; lease: SqliteConnectionLease | null } {
  if (options.store === "unsigned" && process.env.AMC_NO_SIGN !== "1") {
    throw new Error("The unsigned evidence store is only for AMC_NO_SIGN=1 runs; signed evidence belongs in .amc/evidence.sqlite.");
  }
  const scope = readSnapshot.getStore();
  const selected = scope?.workspace === resolve(workspace) ? scope : undefined;
  if (selected && (!options.readonly || options.store !== undefined || selected.dbPath === null)) {
    throw new Error("The source workspace permits only reads of its verified SQLite snapshot.");
  }
  const dbPath = selected?.dbPath ?? join(workspace, options.store === "unsigned" ? UNSIGNED_EVIDENCE_STORE : ".amc/evidence.sqlite");
  if (options.existingOnly) {
    if (options.store !== undefined || selected || options.unsignedSignatures) throw new Error("Expected an existing signed ledger");
    if (!containedExists(workspace, ".amc/evidence.sqlite")) throw noRecord(workspace, dbPath);
    for (const suffix of ["-wal", "-shm", "-journal"]) containedExists(workspace, ".amc/evidence.sqlite" + suffix);
  }
  if (!selected && readsEarlierWorkspace(workspace)) {
    if (!options.readonly) {
      assertNoRestore(workspace);
      checkStorageForCopy(workspace);
    }
    const db = earlierCommandStore(workspace, !!options.existingOnly || !!options.store);
    try {
      // A4 checks the configured durability of every connection, including readers.
      db.pragma(`synchronous = ${ledgerSynchronousMode()}`);
      return { db, lease: null };
    } catch (error) { db.close(); throw error; }
  }
  if (options.readonly) {
    // Public-only exports must never initialize a vault, replace trust anchors,
    // migrate evidence, or create an empty ledger. SQLite may still create WAL
    // coordination sidecars. Immutable mode would risk omitting live WAL evidence.
    if (!existsSync(dbPath)) throw noRecord(workspace, dbPath);
    return {
      db: new Database(dbPath, { readonly: true, fileMustExist: true }),
      lease: null
    };
  }

  assertNoRestore(workspace);
  assertStorageAdmission(workspace);
  const open = () => openWriter(workspace, dbPath, options);
  return withWriterAdmission(workspace, () => options.store || options.existingOnly ? open() : withUpdateNotice(workspace, false, open));
}

function openWriter(workspace: string, dbPath: string, options: LedgerOpenOptions & { unsignedSignatures: boolean }) {
  if (pinProtectedLedger(workspace) && options.unsignedSignatures) throw new Error("protected ledger requires signed evidence");
  // A receipt arriving asynchronously must not initialize a store or reuse a pooled handle to a moved file.
  if (options.existingOnly) {
    const db = new Database(dbPath, { fileMustExist: true });
    try {
      configureWriter(db, workspace);
      assertNoRestore(workspace);
      return { db, lease: null };
    } catch (error) { db.close(); throw error; }
  }
  ensureDir(dirname(dbPath));
  for (const directory of ["blobs", "targets", "runs"]) {
    ensureDir(join(workspace, ".amc", directory));
  }
  if (!options.unsignedSignatures) ensureSigningKeys(workspace);

  const pool = getOrCreateSqlitePool({
    key: `ledger:${resolve(workspace)}:${dbPath}`,
    dbPath,
    maxSize: ledgerPoolSize(),
    configureConnection: db => configureWriter(db, workspace),
    initialize: (db) => runMigrations(db)
  });
  const lease = pool.acquire();
  try {
    assertNoRestore(workspace);
    reconcileLegacyMigrationState(lease.db);
    return { db: lease.db, lease };
  } catch (error) {
    lease.release();
    throw error;
  }
}
