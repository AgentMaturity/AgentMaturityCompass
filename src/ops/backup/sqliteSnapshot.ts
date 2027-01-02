/**
 * WAL-safe copies of SQLite files for backups (P2-09). A byte copy of `evidence.sqlite` and its `-wal` taken while a
 * writer appends can pair a main file and a WAL from different moments. `VACUUM INTO` writes one transactionally
 * consistent database (committed WAL frames included) from a read transaction, and needs no lock on the writer.
 *
 * better-sqlite3's `db.backup()` is the other online-backup route, but it returns a Promise and `createBackup` is
 * synchronous; ADR 018 records the choice. The snapshot has no `-wal` or `-shm`, so those sidecars are not copied.
 */
import Database from "better-sqlite3";
import { closeSync, constants, fstatSync, lstatSync, openSync, readFileSync, readSync, type BigIntStats } from "node:fs";
import { dirname, join } from "node:path";
import { isPayloadFile } from "../../storage/blobs/blobSchema.js";
import { checkBackupBytes } from "./backupLimits.js";

const HEADER = Buffer.from("SQLite format 3\0", "binary");
const SIDECAR = /-(wal|shm|journal)$/;

interface SQLiteSnapshot {
  bytes: Buffer;
  mode: number;
  identity: string;
  references?: string[];
}

function identity(stat: BigIntStats): string {
  return `${stat.dev}:${stat.ino}:${stat.mode}`;
}

function checkSource(path: string, expected: string) {
  const now = lstatSync(path, { bigint: true, throwIfNoEntry: false });
  if (!now?.isFile() || identity(now) !== expected) throw new Error("backup SQLite source changed while preparing");
  return now;
}

// SQLite opens by name. A temporary rename can leave the original inode back at the path after open.
// Check metadata around just that call, before reading any rows. Ordinary WAL appends may continue
// during VACUUM. Retry a busy directory or checkpoint, never a different selected inode.
function openSelected(path: string, expected: string): Database.Database {
  const parent = dirname(path);
  for (let attempt = 0; attempt < 3; attempt++) {
    const folder = lstatSync(parent, { bigint: true });
    const before = checkSource(path, expected);
    const db = new Database(path, { readonly: true, fileMustExist: true });
    let accepted = false;
    try {
      const after = checkSource(path, expected);
      const current = lstatSync(parent, { bigint: true });
      accepted = before.ctimeNs === after.ctimeNs && identity(folder) === identity(current) && folder.ctimeNs === current.ctimeNs;
      if (accepted) return db;
    } finally {
      if (!accepted) db.close();
    }
  }
  throw new Error("backup SQLite source changed while preparing");
}

export function checkSqliteSources(workspace: string, snapshots: ReadonlyMap<string, SQLiteSnapshot>) {
  for (const [path, snapshot] of snapshots) checkSource(join(workspace, path), snapshot.identity);
}

function sqliteSource(path: string): BigIntStats | null {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const head = Buffer.alloc(HEADER.length);
    return readSync(fd, head, 0, head.length, 0) === head.length && head.equals(HEADER) ? fstatSync(fd, { bigint: true }) : null;
  } finally {
    closeSync(fd);
  }
}

/** `files` without the WAL, shared-memory and journal sidecars of SQLite files that are themselves in `files`. */
export function withoutSqliteSidecars(files: string[]): string[] {
  const present = new Set(files);
  return files.filter((rel) => !(SIDECAR.test(rel) && present.has(rel.replace(SIDECAR, ""))));
}

/** A consistent snapshot of every SQLite database among `files` (workspace-relative), keyed by relative path. */
export function snapshotSqliteFiles(workspace: string, files: string[], tempDir: () => string, privateSource?: (name: string) => string): Map<string, SQLiteSnapshot> {
  const snapshots = new Map<string, SQLiteSnapshot>();
  for (const [index, rel] of files.entries()) {
    const source = join(workspace, rel);
    if (SIDECAR.test(rel) || isPayloadFile(rel)) continue;
    const opened = sqliteSource(source);
    if (!opened) continue;
    const expected = identity(opened);
    const dest = join(tempDir(), `snapshot-${index}.sqlite`);
    const db = privateSource ? new Database(privateSource(rel), { readonly: true, fileMustExist: true }) : openSelected(source, expected);
    try {
      db.pragma("busy_timeout = 5000");
      db.prepare("VACUUM INTO ?").run(dest);
    } finally {
      db.close();
    }
    checkSource(source, expected);
    checkBackupBytes(lstatSync(dest).size);
    const references = rel === ".amc/evidence.sqlite" ? retainedFiles(dest, !!privateSource) : undefined;
    snapshots.set(rel, { bytes: readFileSync(dest), mode: Number(opened.mode & 0o777n), identity: expected, references });
  }
  return snapshots;
}


// The verifier still looks for archived files until pruning. Ask the snapshot, never the live connection.
function retainedFiles(snapshot: string, earlier: boolean): string[] {
  const db = new Database(snapshot, { readonly: true, fileMustExist: true });
  try {
    const beforeRetention = earlier && !db.prepare("SELECT 1 FROM pragma_table_info('evidence_events') WHERE name = 'payload_pruned'").get();
    const paths = db.prepare(beforeRetention
      ? "SELECT DISTINCT payload_path FROM evidence_events WHERE payload_inline IS NULL AND payload_path IS NOT NULL"
      : "SELECT DISTINCT coalesce(payload_path, canonical_payload_path) AS file FROM evidence_events " +
      "WHERE payload_pruned = 0 AND payload_inline IS NULL AND coalesce(payload_path, canonical_payload_path) IS NOT NULL");
    return [...new Set((paths.pluck().all() as string[]).map(path => path.replaceAll("\\", "/")))];
  } finally { db.close(); }
}
