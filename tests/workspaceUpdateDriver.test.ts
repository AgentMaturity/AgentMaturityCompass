import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, renameSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import Database from "better-sqlite3";
import { afterEach, expect, test, vi } from "vitest";
import { openLedger } from "../src/ledger/ledger.js";
import * as schema from "../src/ledger/ledgerSchema.js";
import { closeAllSqlitePools } from "../src/storage/sqlitePool.js";
import { probeUpdate } from "../src/setup/updateProbe.js";

function fresh() {
  const home = mkdtempSync(join(tmpdir(), "notice-driver-"));
  const cwd = join(home,"workspace");
  mkdirSync(cwd);
  vi.stubEnv("HOME",home);
  vi.stubEnv("AMC_HOME",join(home,"home"));
  vi.stubEnv("AMC_CREDENTIALS_FILE",join(home,"credentials"));
  vi.stubEnv("AMC_NO_SIGN","1");
  return { cwd, file:join(cwd,".amc/evidence.sqlite") };
}
afterEach(() => { closeAllSqlitePools(); vi.restoreAllMocks(); vi.unstubAllEnvs(); });

test("a new workspace and a stub chat produce no SQLite warnings", () => {
  const {cwd} = fresh();
  const env = {...process.env, AMC_NO_SIGN:undefined, AMC_VAULT_PASSPHRASE:randomUUID(),
    AMC_VAULT_REMEMBER:"0", AMC_NO_AUTO_REBUILD:"1", CI:"1"};
  for (const args of [["init","--minimal"],["status"],["doctor"],["agent-loop","run","Hello","--provider","stub","--tools","none","--trust-workspace","--json"]]) {
    const result = spawnSync(process.execPath,[resolve("dist/amc.js"),...args],{
      cwd,env,encoding:"utf8",input:"",timeout:25000
    });
    expect.soft(result.stderr, args[0]).not.toMatch(/sqlite/i);
    expect.soft(result.status, args[0]).toBe(0);
  }
}, 60000);

test("damaged storage reports the original SQLite error", () => {
  const {cwd,file} = fresh();
  mkdirSync(join(cwd,".amc"));
  writeFileSync(file,"not a database");
  const db = new Database(file);
  let original: unknown;
  try { db.pragma("journal_mode = WAL"); } catch (error) { original = error; } finally { db.close(); }
  expect(original).toBeInstanceOf(Database.SqliteError);
  expect(() => openLedger(cwd)).toThrowError(original as Error);
  expect(probeUpdate(cwd,true).notice).toBeNull();
});

test("a leftover rollback journal cannot block the writer", () => {
  const {cwd,file} = fresh();
  mkdirSync(join(cwd,".amc"));
  writeFileSync(file+"-journal",Buffer.alloc(1024,1));
  expect(probeUpdate(cwd,true)).toMatchObject({store:"unknown",notice:null});
  const db = new Database(file);
  schema.runMigrations(db);
  db.close();
  writeFileSync(file+"-journal",Buffer.alloc(1024,1));
  expect(probeUpdate(cwd,true).notice).toBeNull();
  openLedger(cwd).close();
});

test("200 opens of the same completed store read the migration list at most twice", () => {
  const {cwd,file} = fresh();
  openLedger(cwd).close();
  closeAllSqlitePools();
  const check = vi.spyOn(schema,"schemaIsCurrent");
  for (let i=0;i<200;i++) openLedger(cwd).close();
  expect(check.mock.calls.length).toBeLessThanOrEqual(2);
  closeAllSqlitePools();
  renameSync(file,file+".previous");
  const db = new Database(file);
  schema.runMigrations(db);
  db.exec("DROP INDEX idx_events_session_rowid; DELETE FROM schema_migrations WHERE version=21");
  db.close();
  expect(probeUpdate(cwd,true)).toMatchObject({store:"earlier",marked:true,notice:expect.any(Object)});
});
