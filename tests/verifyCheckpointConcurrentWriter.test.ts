/**
 * An honest writer that appends rows and signs the next checkpoint while verify reads the ledger must not make verify
 * fail, and a cut made while the checkpoint writer reads must not be signed over. The writes are placed at fixed points
 * inside the readers through two wrapped modules; they go through a second SQLite connection, as another process would.
 */
import Database from "better-sqlite3";
import { syncBuiltinESMExports } from "node:module";
import fs, { copyFileSync, cpSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { verifyLedgerIntegrity } from "../src/ledger/ledgerVerification.js";
import { closeAllSqlitePools } from "../src/storage/sqlitePool.js";
import { checkpointLedger, checkpointsDir } from "../src/time/checkpoint.js";
import { lockVault } from "../src/vault/vault.js";
import { appendCheckpointRow, appendSession, checkpointedWorkspace, freshHome, removeSessions } from "./helpers/checkpointWorkspace.js";
import { workspaceKeyTrust } from "./helpers/trustContext.js";

/** One-shot actions run at a fixed point: before verify's first ledger read, after its rows were read, after the writer's check. */
const at: { firstRead?: () => void; rowsRead?: () => void; writerChecked?: () => void } = {};
const fire = (point: keyof typeof at) => { const action = at[point]; at[point] = undefined; action?.(); };

vi.mock("../src/keys/operationalLedgerReader.js", async (original) => {
  const actual = await original<typeof import("../src/keys/operationalLedgerReader.js")>();
  return { ...actual, operationalLedgerProblems: (...args: Parameters<typeof actual.operationalLedgerProblems>) => { fire("firstRead"); return actual.operationalLedgerProblems(...args); } };
});
vi.mock("../src/ledger/outcomeVerification.js", async (original) => {
  const actual = await original<typeof import("../src/ledger/outcomeVerification.js")>();
  return { ...actual, verifyOutcomeEvents: (...args: Parameters<typeof actual.verifyOutcomeEvents>) => { fire("rowsRead"); return actual.verifyOutcomeEvents(...args); } };
});
vi.mock("../src/ledger/sealRefusals.js", async (original) => {
  const actual = await original<typeof import("../src/ledger/sealRefusals.js")>();
  return { ...actual, compareLedgerWithCheckpoints: (...args: Parameters<typeof actual.compareLedgerWithCheckpoints>) => {
    const comparison = actual.compareLedgerWithCheckpoints(...args);
    fire("writerChecked");
    return comparison;
  } };
});

vi.setConfig({ testTimeout: 60_000 });
const roots: string[] = [];
beforeEach(() => {
  freshHome(roots);
  vi.stubEnv("AMC_VAULT_PASSPHRASE", "synthetic-concurrent-writer");
  vi.stubEnv("AMC_SESSION_STORE", "sqlite");
});
afterEach(() => {
  for (const point of Object.keys(at) as Array<keyof typeof at>) at[point] = undefined;
  vi.unstubAllEnvs();
  for (const root of roots.splice(0)) { lockVault(root); rmSync(root, { recursive: true, force: true }); }
});

/**
 * The workspace a writer will reach: a copy of `root` (same keys, same default workspace id) that gains one session
 * and signs checkpoint 2 over it. `land` then puts the copy's new rows into `root` through a second connection, and the
 * checkpoint file after them, in the order the writer uses.
 */
async function nextCheckpointElsewhere(root: string): Promise<{ land: () => void }> {
  const twin = mkdtempSync(join(tmpdir(), "amc-checkpoint-twin-"));
  roots.push(twin);
  cpSync(root, twin, { recursive: true });
  appendSession(twin, "concurrent", ["written while verify reads"]);
  expect(await checkpointLedger(twin)).toMatchObject({ sequence: 2, status: "pending" });
  closeAllSqlitePools();
  return { land: () => {
    const db = new Database(join(root, ".amc", "evidence.sqlite"));
    try {
      db.prepare("ATTACH DATABASE ? AS twin").run(join(twin, ".amc", "evidence.sqlite"));
      const tables = db.prepare("SELECT name FROM twin.sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all() as Array<{ name: string }>;
      db.transaction(() => {
        for (const { name } of tables) {
          db.exec(`INSERT INTO main."${name}" SELECT * FROM twin."${name}" WHERE rowid > (SELECT COALESCE(MAX(rowid), 0) FROM main."${name}")`);
        }
      })();
    } finally { db.close(); }
    copyFileSync(join(checkpointsDir(twin), "2.json"), join(checkpointsDir(root), "2.json"));
  } };
}

test("a row and the next checkpoint written while verify reads the ledger do not read as removed rows", async () => {
  const root = await checkpointedWorkspace(roots);
  const writer = await nextCheckpointElsewhere(root);
  const trust = workspaceKeyTrust(root);
  at.rowsRead = writer.land;
  expect(verifyLedgerIntegrity(root, { trust }).errors).toEqual([]);
  expect(at.rowsRead).toBeUndefined();
  // Read again with nothing running: the landed rows and checkpoint 2 are an honest ledger.
  freshHome(roots);
  expect(verifyLedgerIntegrity(root, { trust }).errors).toEqual([]);
  expect(readdirSync(checkpointsDir(root)).sort()).toEqual(["1.json", "2.json"]);
});

test("a checkpoint and its time row written after the files were read and before the snapshot's first read give no finding", async () => {
  const root = await checkpointedWorkspace(roots);
  const writer = await nextCheckpointElsewhere(root);
  const trust = workspaceKeyTrust(root);
  at.firstRead = () => { writer.land(); appendCheckpointRow(root, 2); };
  expect(verifyLedgerIntegrity(root, { trust }).errors).toEqual([]);
  expect(at.firstRead).toBeUndefined();
});

test("the checks that read a contradiction still fail with the files read before the snapshot", async () => {
  const cut = await checkpointedWorkspace(roots);
  removeSessions(cut, ["after", "covered"]);
  expect(verifyLedgerIntegrity(cut, { trust: workspaceKeyTrust(cut) }).errors.join("\n")).toContain("the ledger no longer holds the head of signed checkpoint 1");
  const fileGone = await checkpointedWorkspace(roots);
  appendCheckpointRow(fileGone, 1);
  rmSync(join(checkpointsDir(fileGone), "1.json"));
  expect(verifyLedgerIntegrity(fileGone, { trust: workspaceKeyTrust(fileGone) }).errors.join("\n"))
    .toContain("the ledger records signed checkpoint 1, which the checkpoint files no longer hold");
});

test("rows removed while the checkpoint writer reads the ledger are not signed over", async () => {
  const root = await checkpointedWorkspace(roots);
  appendSession(root, "later", ["five"]);
  // Everything after the first session goes, so what is left still verifies up to its own head.
  at.writerChecked = () => removeSessions(root, ["covered", "after", "later"]);
  // The file preserves what the writer saw. The recheck before contacting the timestamp service refuses the cut.
  await expect(checkpointLedger(root)).rejects.toThrow(/stays pending.*no longer holds the head of signed checkpoint 2/);
  expect(at.writerChecked).toBeUndefined();
  expect(readdirSync(checkpointsDir(root)).sort()).toEqual(["1.json", "2.json"]);
  freshHome(roots);
  const errors = verifyLedgerIntegrity(root, { trust: workspaceKeyTrust(root) }).errors.join("\n");
  expect(errors).toMatch(/the ledger no longer holds the head of signed checkpoint 2/);
});

test("a reader during the next checkpoint write never sees a partial numbered file", async () => {
  const root = await checkpointedWorkspace(roots);
  appendSession(root, "later", ["five"]);
  const trust = workspaceKeyTrust(root);
  const original = fs.writeSync;
  let seen: string[] | undefined;
  // Pause with the temporary file open, before the first byte is written.
  fs.writeSync = ((...args: unknown[]) => {
    const data = args[1];
    if (seen === undefined && Buffer.isBuffer(data) && data.includes("amc.ledger-checkpoint")) {
      seen = verifyLedgerIntegrity(root, { trust }).errors;
    }
    return Reflect.apply(original, fs, args);
  }) as typeof fs.writeSync;
  syncBuiltinESMExports();
  try {
    expect(await checkpointLedger(root)).toMatchObject({ sequence: 2, status: "pending" });
  } finally {
    fs.writeSync = original;
    syncBuiltinESMExports();
  }
  expect(seen).toEqual([]);
  expect(readdirSync(checkpointsDir(root)).sort()).toEqual(["1.json", "2.json"]);
});
