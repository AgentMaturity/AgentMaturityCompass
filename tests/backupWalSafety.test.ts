/**
 * P2-09 WAL-safe backups: a backup taken while another process appends restores to a database that passes
 * `PRAGMA integrity_check` and chain verification, because SQLite files are captured as one consistent snapshot.
 */
import Database from "better-sqlite3";
import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, expect, it, vi } from "vitest";
import { createBackup } from "../src/ops/backup/backupEngine.js";
import { decryptBackupPayload } from "../src/ops/backup/backupCrypto.js";
import { openLedger, verifyLedgerIntegrity } from "../src/ledger/ledger.js";
import { extractValidatedTarGzipArchive } from "../src/security/safeTarArchive.js";
import { snapshotSqliteFiles, withoutSqliteSidecars } from "../src/ops/backup/sqliteSnapshot.js";
import { lockVault } from "../src/vault/vault.js";
import { initWorkspace } from "../src/workspace.js";

const monitorOpen = vi.hoisted(() => ({ before: undefined as ((path: string) => () => void) | undefined }));
vi.mock("better-sqlite3", async importOriginal => {
  const sqlite = await importOriginal<typeof import("better-sqlite3")>();
  return { ...sqlite, default: new Proxy(sqlite.default, {
    construct(target, args) {
      const finish = monitorOpen.before?.(args[0]);
      try { return Reflect.construct(target, args); }
      finally { finish?.(); }
    }
  }) };
});

const BACKUP_PASS = "wal-safety-backup-passphrase";
const roots: string[] = [];
afterEach(() => {
  vi.unstubAllEnvs();
  for (const root of roots.splice(0)) { lockVault(join(root, "ws")); rmSync(root, { recursive: true, force: true }); }
});

const APPENDER = `
  import { openLedger } from ${JSON.stringify(pathToFileURL(resolve("src/ledger/ledger.ts")).href)};
  const [workspace, ms] = process.argv.slice(1);
  const ledger = openLedger(workspace);
  ledger.startSession({ sessionId: "concurrent", runtime: "unknown", binaryPath: "test", binarySha256: "fixture" });
  const end = Date.now() + Number(ms);
  let n = 0;
  while (Date.now() < end) {
    ledger.appendEvidence({ sessionId: "concurrent", runtime: "unknown", eventType: "stdout", payload: "row " + n + " " + "x".repeat(3000), inline: true });
    if (++n === 40) console.log("ready");
    // Leave the write lock free every ten appends, as real writers do, for longer than SQLite's longest busy-retry
    // sleep (100 ms): a shorter gap falls between retries on a loaded runner and the backup's own audit row is
    // starved past the 5 s busy timeout ("database is locked").
    if (n % 10 === 0) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 120);
  }
  ledger.close();
  console.log("done " + n);
`;

it("restores a database that passes integrity_check and chain verification after a backup during appends", async () => {
  const root = mkdtempSync(join(tmpdir(), "amc-wal-safety-"));
  roots.push(root);
  const workspace = join(root, "ws");
  mkdirSync(workspace);
  vi.stubEnv("AMC_BACKUP_PASSPHRASE", BACKUP_PASS);
  initWorkspace({ workspacePath: workspace, trustBoundaryMode: "isolated" });

  const child = spawn(process.execPath, ["--import", "tsx", "--input-type=module", "--eval", APPENDER, workspace, "6000"], { env: { ...process.env }, stdio: ["ignore", "pipe", "pipe"] });
  let out = "";
  const exited = new Promise<number | null>((done) => child.on("exit", done));
  await new Promise<void>((ready, fail) => {
    child.stdout.on("data", (chunk: Buffer) => { out += chunk.toString(); if (out.includes("ready")) ready(); });
    child.on("exit", () => fail(new Error(`appender exited early: ${out}`)));
  });
  const created = createBackup({ workspace, outFile: join(root, "during-appends.amcbackup") });
  expect(await exited).toBe(0);
  expect(out).toMatch(/done \d+/);

  const unpacked = join(root, "unpacked");
  mkdirSync(unpacked);
  extractValidatedTarGzipArchive({ file: created.outFile, destination: unpacked, label: "wal safety backup", limits: { maxEntries: 10_000,
    maxCompressedBytes: 512 * 1024 * 1024, maxEntryBytes: 512 * 1024 * 1024, maxTotalBytes: 1024 * 1024 * 1024, maxPathBytes: 1024 } });
  const manifest = JSON.parse(readFileSync(join(unpacked, "manifest.json"), "utf8"));
  expect(manifest.files.map((file: { path: string }) => file.path).filter((path: string) => /evidence\.sqlite-(wal|shm)$/.test(path))).toEqual([]);
  const plain = decryptBackupPayload({ encrypted: readFileSync(join(unpacked, "payload", "workspace.tar.gz.enc")), passphrase: BACKUP_PASS, envelope: manifest.payload.encryption });
  const restored = join(root, "restored");
  mkdirSync(restored);
  writeFileSync(join(root, "payload.tar.gz"), plain);
  expect(spawnSync("tar", ["-xzf", join(root, "payload.tar.gz"), "-C", restored]).status).toBe(0);

  const db = new Database(join(restored, ".amc", "evidence.sqlite"), { readonly: true });
  try {
    expect(db.pragma("integrity_check", { simple: true })).toBe("ok");
    expect((db.prepare("SELECT COUNT(*) AS n FROM evidence_events WHERE session_id = 'concurrent'").get() as { n: number }).n).toBeGreaterThanOrEqual(40);
  } finally {
    db.close();
  }
  const chain = verifyLedgerIntegrity(restored).chain.errors.filter((error) => /hash mismatch|signature invalid|payload/.test(error));
  expect(chain).toEqual([]);
}, 120_000);

it("refuses a different database between identification and the SQLite snapshot", () => {
  const root = mkdtempSync(join(tmpdir(), "amc-selected-db-"));
  roots.push(root);
  for (const name of ["selected.sqlite", "replacement.sqlite"]) {
    const db = new Database(join(root, name));
    try { db.exec("CREATE TABLE rows (id INTEGER PRIMARY KEY)"); }
    finally { db.close(); }
  }
  expect(() => snapshotSqliteFiles(root, ["selected.sqlite"], () => {
    renameSync(join(root, "selected.sqlite"), join(root, "previous.sqlite"));
    renameSync(join(root, "replacement.sqlite"), join(root, "selected.sqlite"));
    return root;
  })).toThrow("backup SQLite source changed while preparing");
});

it.each([false, true])("takes no snapshot from a database temporarily moved into the selected path during open (repeated %s)", repeated => {
  const root = mkdtempSync(join(tmpdir(), "amc-open-db-"));
  roots.push(root);
  const source = join(root, "selected.sqlite"), other = join(root, "other.sqlite"), previous = join(root, "previous.sqlite");
  for (const [index, file] of [source, other].entries()) {
    const db = new Database(file);
    try {
      db.exec("CREATE TABLE rows (id INTEGER PRIMARY KEY)");
      db.prepare("INSERT INTO rows VALUES (?)").run(index + 1);
    } finally { db.close(); }
  }
  let moved = 0;
  monitorOpen.before = path => {
    if (path !== source || (moved && !repeated)) return () => {};
    moved++;
    renameSync(source, previous);
    renameSync(other, source);
    return () => { renameSync(source, other); renameSync(previous, source); };
  };
  try {
    const capture = () => snapshotSqliteFiles(root, ["selected.sqlite"], () => root);
    if (repeated) expect(capture).toThrow("backup SQLite source changed while preparing");
    else {
      const bytes = capture().get("selected.sqlite")!.bytes;
      const db = new Database(bytes);
      try { expect(db.prepare("SELECT id FROM rows").pluck().get()).toBe(1); }
      finally { db.close(); }
    }
    expect(moved).toBeGreaterThan(0);
  } finally { monitorOpen.before = undefined; }
});

it("drops only the sidecars of SQLite files that are themselves backed up", () => {
  expect(withoutSqliteSidecars([".amc/evidence.sqlite", ".amc/evidence.sqlite-wal", ".amc/evidence.sqlite-shm", ".amc/orphan.sqlite-wal", ".amc/notes-wal"]))
    .toEqual([".amc/evidence.sqlite", ".amc/orphan.sqlite-wal", ".amc/notes-wal"]);
});

// 2026-11-19: one cause of the flake ("database is locked" in createBackup's ops audit, CI 2026-11-17): every openLedger
// ran INSERT OR IGNORE on schema_migrations, which takes SQLite's write lock even when the row exists, so a plain open
// waited behind any other writer and failed after the 5 s busy timeout. An open now only reads unless the row is missing.
// The ops audit append that follows still writes, so it can still wait behind a writer under the same timeout.
it("opens the ledger while another process holds the write lock, without waiting for it", () => {
  const root = mkdtempSync(join(tmpdir(), "amc-wal-open-"));
  roots.push(root);
  const workspace = join(root, "ws");
  mkdirSync(workspace);
  initWorkspace({ workspacePath: workspace, trustBoundaryMode: "isolated" });
  openLedger(workspace).close();
  const holder = new Database(join(workspace, ".amc", "evidence.sqlite"));
  try {
    holder.exec("BEGIN IMMEDIATE");
    openLedger(workspace).close();
  } finally {
    holder.exec("ROLLBACK");
    holder.close();
  }
}, 30_000);
