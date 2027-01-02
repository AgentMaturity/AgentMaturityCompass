import { createHmac, randomBytes } from "node:crypto";
import { closeSync, lstatSync, openSync } from "node:fs";
import { join } from "node:path";
import Database from "better-sqlite3";
import { containedExists } from "../utils/containedFs.js";

export interface FailureWindow {
  count: number;
  resetTs: number;
  refused: boolean;
}
const buckets = ["pairs", "users", "untrusted"] as const;
type FullUntil = Partial<Record<typeof buckets[number], number>>;
function emptyWindows() {
  return { pairs: new Map<string, FailureWindow>(), users: new Map<string, FailureWindow>(), untrusted: new Map<string, FailureWindow>() };
}

const filename = "login-windows.sqlite";
function openWindows(directory: string): Database.Database {
  const file = join(directory, filename);
  if (!containedExists(directory, filename)) {
    try { closeSync(openSync(file, "wx", 0o600)); }
    catch (e) { if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e; }
  }
  if (!containedExists(directory, filename)) throw new Error("Missing login state.");
  const info = lstatSync(file);
  if (process.platform !== "win32" && ((info.mode & 0o077) !== 0 || info.uid !== process.getuid?.())) {
    throw new Error("Login state must be private to the service account.");
  }
  for (const suffix of ["-journal", "-wal", "-shm"]) containedExists(directory, filename + suffix);
  const db = new Database(file, { fileMustExist: true, timeout: 3000 });
  try {
    db.exec("PRAGMA trusted_schema=OFF; PRAGMA synchronous=FULL; PRAGMA secure_delete=ON;");
    db.exec(`CREATE TABLE IF NOT EXISTS login_salt(id INTEGER PRIMARY KEY CHECK (id = 1), salt BLOB NOT NULL);
      CREATE TABLE IF NOT EXISTS login_windows(
        bucket TEXT NOT NULL, digest TEXT NOT NULL, count INTEGER NOT NULL CHECK (count > 0),
        reset_ts INTEGER NOT NULL, refused INTEGER NOT NULL CHECK (refused IN (0, 1)), UNIQUE(bucket, digest));
      CREATE INDEX IF NOT EXISTS login_expiry ON login_windows(reset_ts);`);
    return db;
  } catch (e) { db.close(); throw e; }
}

/** Admission counters are mutable authentication state. Store no passwords, raw account names, or IP addresses.
 * Only the three relevant windows enter memory. Each update serializes with other connections to the same file. */
export function loginWindows(directory: string | undefined, capacity: number) {
  const memory = emptyWindows();
  return function update<T>(pair: string, user: string, now: number, action: (windows: typeof memory, full: FullUntil) => T): T {
    const full: FullUntil = {};
    if (!directory) {
      for (const bucket of buckets) {
        const map = memory[bucket];
        const entry = map.get(bucket === "pairs" ? pair : user);
        if (map.size < capacity || (entry && entry.resetTs > now)) continue;
        let first = Infinity;
        for (const [name, window] of map) {
          if (window.resetTs <= now) map.delete(name);
          else first = Math.min(first, window.resetTs);
        }
        if (map.size >= capacity) full[bucket] = first;
      }
      return action(memory, full);
    }
    const db = openWindows(directory);
    try {
      return db.transaction(() => {
        const windows = emptyWindows();
        const prior = db.prepare("SELECT salt FROM login_salt WHERE id = 1").get() as { salt: Buffer } | undefined;
        const salt = prior?.salt ?? randomBytes(32);
        if (!prior) {
          if (db.prepare("SELECT 1 FROM login_windows LIMIT 1").get()) throw new Error("Login state salt is missing.");
          db.prepare("INSERT INTO login_salt(id, salt) VALUES (1, ?)").run(salt);
        }
        if (!Buffer.isBuffer(salt) || salt.length !== 32) throw new Error("Invalid login state salt.");
        db.prepare("DELETE FROM login_windows WHERE reset_ts <= ?").run(now);
        const get = db.prepare("SELECT count, reset_ts AS resetTs, refused FROM login_windows WHERE bucket=? AND digest=?");
        const slots = buckets.map(bucket => {
          const key = bucket === "pairs" ? pair : user;
          const digest = createHmac("sha256", salt).update(bucket).update("\0").update(key).digest("hex");
          const row = get.get(bucket, digest) as { count: number; resetTs: number; refused: number } | undefined;
          if (row) {
            if (!Number.isSafeInteger(row.count) || row.count < 1 || !Number.isSafeInteger(row.resetTs) || ![0, 1].includes(row.refused)) {
              throw new Error("Invalid login window.");
            }
            windows[bucket].set(key, { ...row, refused: row.refused === 1 });
          } else {
            const { n, first } = db.prepare("SELECT count(*) AS n, min(reset_ts) AS first FROM login_windows WHERE bucket=?")
              .get(bucket) as { n: number; first: number | null };
            if (n >= capacity) {
              if (!Number.isSafeInteger(first) || !first || first <= now) throw new Error("Invalid login window expiry.");
              full[bucket] = first;
            }
          }
          return { bucket, key, digest, row };
        });
        const result = action(windows, full);
        for (const { bucket, key, digest, row } of slots) {
          const next = windows[bucket].get(key);
          if (!next) {
            if (row) db.prepare("DELETE FROM login_windows WHERE bucket=? AND digest=?").run(bucket, digest);
            continue;
          }
          if (next.count === row?.count && Number(next.refused) === row.refused && next.resetTs === row.resetTs) continue;
          if (!row && full[bucket]) throw new Error("No free login counter.");
          db.prepare(`INSERT INTO login_windows(bucket, digest, count, reset_ts, refused) VALUES (?, ?, ?, ?, ?)
            ON CONFLICT(bucket, digest) DO UPDATE SET count=excluded.count, reset_ts=excluded.reset_ts, refused=excluded.refused`)
            .run(bucket, digest, next.count, next.resetTs, Number(next.refused));
        }
        return result;
      }).immediate();
    } finally { db.close(); }
  };
}
