import { createHash } from "node:crypto";
import { closeSync, lstatSync, openSync, opendirSync, readSync, realpathSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import type Database from "better-sqlite3";
import { hasTable, schemaIsCurrent } from "../ledger/ledgerSchema.js";
import { containedExists, readContainedOrNull, readContainedStream, recordDirectory } from "../utils/containedFs.js";

export const updateMessage = "AMC will update how this folder keeps its records. The earlier AMC cannot open the updated folder. Make a copy first. Save the public key .amc/keys/auditor_ed25519.pub outside this folder so you can check who signed the copy.";
export const updateMark = ".amc/records-and-chats-v1";
const store = ".amc/evidence.sqlite";

export interface UpdateProbe {
  store: "missing" | "earlier" | "current" | "unknown";
  marked: boolean;
  reviewed: boolean;
  notice: { command: string; digest: string } | null;
  /** Why the store is unknown, when AMC has words for it. An error of the system or of SQLite has only a code. */
  reason?: string;
}

/** Stream from a checked descriptor. Do not open the source by name again. */
export function duplicate(workspace: string, name: string, destination: string): void {
  readContainedStream(workspace, name, (fd, file) => {
    const buffer = Buffer.allocUnsafe(256 * 1024);
    const target = openSync(destination, "wx", 0o600);
    try {
      for (let left = file.size; left > 0;) {
        const count = readSync(fd, buffer, 0, Math.min(left, buffer.length), null);
        if (!count) throw new Error("AMC is updating or using this folder. Wait for setup and other work to finish, then try again.");
        writeFileSync(target, buffer.subarray(0, count));
        left -= count;
      }
    } finally { closeSync(target); }
  });
}

function head(workspace: string, file: string): Buffer | null {
  return readContainedStream(workspace, file, (fd) => {
    const bytes = Buffer.alloc(128);
    return bytes.subarray(0, readSync(fd, bytes, 0, bytes.length, 0));
  });
}

function earlierChats(workspace: string): boolean {
  const path = recordDirectory(workspace, join(workspace, ".amc/studio-native-tasks"));
  if (!path) return false;
  const dir = opendirSync(path);
  try {
    for (let i = 0; i < 32; ++i) {
      const entry = dir.readSync();
      if (!entry) return false;
      if (/^[a-f0-9]{64}\.json$/.test(entry.name)) return true;
    }
    return true; // A busy directory is never assumed empty.
  } finally { dir.closeSync(); }
}

// The addon samples SQLITE_USE_URI only on first load. Keep the setting local to
// that synchronous load so unrelated commands and child processes never inherit it.
let driver: typeof Database | undefined;
function sqlite(runtime?: string): typeof Database {
  if (driver) return driver;
  const load = createRequire(runtime ? join(runtime, "node_modules/agent-maturity-compass/package.json") : import.meta.url);
  const Driver = load("better-sqlite3") as typeof Database;
  const previous = process.env.SQLITE_USE_URI;
  try {
    process.env.SQLITE_USE_URI = "1";
    new Driver(":memory:").close();
    driver = Driver;
  } finally {
    if (previous === undefined) delete process.env.SQLITE_USE_URI;
    else process.env.SQLITE_USE_URI = previous;
  }
  return Driver;
}

function reader(file: string, live: boolean, runtime?: string, privateStore?: () => string): Database.Database {
  const Driver = sqlite(runtime);
  const options = { readonly: true, fileMustExist: true };
  if (!live) {
    try { return new Driver(pathToFileURL(file).href + "?mode=ro&immutable=1", options); }
    catch (error) {
      // When another caller loaded the driver without URI support it treats the URI as a literal path.
      if ((error as NodeJS.ErrnoException).code !== "SQLITE_CANTOPEN") throw error;
    }
  }
  // A backup must not let a WAL reader create sidecars in the source.
  return new Driver(privateStore?.() ?? file, options);
}

export function readUpdateStore(workspace: string, runtime?: string, privateStore?: () => string): Database.Database {
  const live = Boolean(head(workspace, store + "-wal")?.length);
  if (live) containedExists(workspace, store + "-shm");
  return reader(join(workspace, store), live, runtime, privateStore);
}

function inspectStore(workspace: string, runtime?: string, privateStore?: () => string): number {
  const db = readUpdateStore(workspace, runtime, privateStore);
  try {
    if (schemaIsCurrent(db)) return -1;
    if (!hasTable(db, "schema_migrations")) return 0;
    return (db.prepare("SELECT MAX(version) AS version FROM schema_migrations").get() as {version:number | null}).version ?? 0;
  } finally { db.close(); }
}

/** A name beside the folder that no file has yet. */
export function freeName(workspace: string): string | null {
  let timestamp = 0;
  for (let i = 1; i <= 1000; ++i) {
    const name = "../before-update" + (i === 1 ? "" : "-" + i) + ".amcbackup";
    const taken = lstatSync(join(workspace, name), { throwIfNoEntry: false });
    if (!taken) return name;
    timestamp = Math.floor(taken.mtimeMs);
  }
  // The last occupied name supplies a stable time across the desktop, CLI and locked recheck.
  for (let offset = 0; offset < 32; ++offset) {
    const name = "../before-update-" + (timestamp + offset) + ".amcbackup";
    if (!lstatSync(join(workspace, name), { throwIfNoEntry: false })) return name;
  }
  return null;
}

const completed = new Map<string, { dev: number; ino: number }>();
const current: UpdateProbe = Object.freeze({ store: "current", marked: true, reviewed: false, notice: null });
const unknown: UpdateProbe = Object.freeze({ store: "unknown", marked: false, reviewed: false, notice: null });

/** Only a hint for choosing whether to inspect a live WAL. The live store still decides the update. */
export function isKnownCurrentStore(workspace: string): boolean {
  try {
    const file = resolve(workspace, store), prior = completed.get(file);
    const stat = lstatSync(file, { throwIfNoEntry: false });
    if (!stat) return false;
    if (prior && prior.dev === stat.dev && prior.ino === stat.ino) return true;
    if (readContainedOrNull(workspace, updateMark, 32)?.toString() !== "done\n" || !containedExists(workspace, store)) return false;
    const db = reader(file, false, undefined, () => { throw new Error("No immutable reader"); });
    try { return schemaIsCurrent(db); }
    finally { db.close(); }
  } catch { return false; }
}

export function probeUpdate(workspace: string, includeChats: boolean, runtime?: string, privateStore?: () => string): UpdateProbe {
  try {
    const file = resolve(workspace, store);
    const stat = lstatSync(file, { throwIfNoEntry: false });
    const prior = privateStore ? undefined : completed.get(file);
    if (prior && stat && stat.dev === prior.dev && stat.ino === prior.ino) return current;
    if (prior) completed.delete(file);
    if (!stat && ["-wal", "-shm", "-journal"].some(suffix => containedExists(workspace, store + suffix))) return unknown;
    if (head(workspace, store + "-journal")?.length) return unknown;
    const header = head(workspace, store);
    if (header !== null && header.subarray(0,16).toString() !== "SQLite format 3\0") return unknown;
    const version = header === null ? null : inspectStore(workspace, runtime, privateStore);
    const mark = readContainedOrNull(workspace, updateMark, 32)?.toString();
    if (stat && version === -1 && mark === "done\n") {
      completed.set(file, { dev: stat.dev, ino: stat.ino });
      return current;
    }
    const state: UpdateProbe = { store: version === null ? "missing" : version < 0 ? "current" : "earlier",
      marked: mark === "done\n", reviewed: mark === "reviewed\n", notice: null };
    if (state.reviewed) return state;
    const histories = ["monitor","auditor","lease","session"].map(role => head(workspace, ".amc/keys/" + role + "_history.json"));
    const oldKeys = histories.some(value => value?.toString().trimStart().startsWith("["));
    if (state.store !== "earlier" && !oldKeys && !((includeChats || state.store === "missing") && earlierChats(workspace))) return state;
    const tagged = version === null ? oldKeys : version >= 0 && version <= 9;
    const name = freeName(workspace);
    if (!name) return unknown;
    const command = "amc backup create " + (tagged ? "" : '--workspace "$PWD" ') + "--out " + name;
    const digest = createHash("sha256").update(JSON.stringify([realpathSync(workspace), updateMessage, command,
      // Setup can create missing keys between the first approval and the ledger open.
      // For a schema change it is the store, not the newly created keys, that identifies the update.
      header, state.store === "earlier" ? null : histories, version])).digest("hex");
    return { ...state, notice: { command, digest } };
  } catch (error) {
    // Only the normal ledger path decides whether to recover, refuse or migrate a store.
    return error instanceof Error && !("code" in error) ? { ...unknown, reason: error.message } : unknown;
  }
}
