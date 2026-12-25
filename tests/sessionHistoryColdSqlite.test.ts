import { spawn } from "node:child_process";
import { appendFileSync, copyFileSync, existsSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { initWorkspace } from "../src/workspace.js";
import { SessionService } from "../src/session/sessionService.js";
import { loadSessionEventHistory } from "../src/session/sessionEventHistory.js";
import { SqliteSessionEventStore } from "../src/persistence/sqliteSessionEventStore.js";
import { closeAllSqlitePools } from "../src/storage/sqlitePool.js";
import { lockVault } from "../src/vault/vault.js";
import { sha256Hex } from "../src/utils/hash.js";

let workspace: string, database: string, wal: string;
beforeEach(() => {
  vi.stubEnv("AMC_SESSION_STORE", "sqlite"); vi.stubEnv("AMC_NO_SIGN", undefined);
  vi.stubEnv("AMC_EXPECTED_MONITOR_FINGERPRINT", undefined);
  vi.stubEnv("AMC_VAULT_PASSPHRASE", "disposable-cold-history-fixture");
  workspace = mkdtempSync(join(tmpdir(), "amc-cold-sqlite-history-"));
  initWorkspace({ workspacePath: workspace, agentId: "default", trustBoundaryMode: "isolated" });
  const session = new SessionService(workspace);
  session.open({ sessionId: "cold-subject", agentId: "default", harnessVersion: "fixture",
    compositionDigest: sha256Hex("composition"), policyDigest: sha256Hex("policy") });
  session.startTurn({ trigger: "user" }); session.recordUserMessage("persisted fixture only");
  session.endTurn({ reason: "complete" }); session.sealTurn(); session.close({ reason: "fixture finished" });
  closeAllSqlitePools(); lockVault(workspace);
  database = join(workspace, ".amc/evidence.sqlite"); wal = database + "-wal";
  expect(existsSync(wal)).toBe(false);
});
afterEach(() => {
  vi.restoreAllMocks(); closeAllSqlitePools(); lockVault(workspace); vi.unstubAllEnvs();
  rmSync(workspace, { recursive: true, force: true });
});

test("cold first SQLite read tolerates only its newly empty coordination WAL", () => {
  const before = readFileSync(database);
  const result = loadSessionEventHistory({ workspace, sessionId: "cold-subject", requireSealed: true });
  expect(result.events.map(row => row.event_type)).toEqual(["session/open", "turn/start", "user/message", "turn/end", "turn/seal", "session/close"]);
  expect(result.verification.payloads).toBe("not-read");
  expect(statSync(wal).size).toBe(0); expect(readFileSync(database)).toEqual(before);
});

test("a separate built native-SDK process cold-loads without a vault passphrase or warm connection", async () => {
  const code = `import {loadSessionEventHistory} from 'agent-maturity-compass/sdk/native';
    const result=loadSessionEventHistory({workspace:process.argv[1],sessionId:'cold-subject',agentId:'default',requireSealed:true});
    console.log(JSON.stringify({pid:process.pid,ids:result.events.map(row=>row.id),verification:result.verification}));`;
  const result = await new Promise<{ exit: number | null; stdout: string; stderr: string }>((done, reject) => {
    const child = spawn(process.execPath, ["--input-type=module", "-e", code, workspace], {
      stdio: ["ignore", "pipe", "pipe"], env: { PATH: process.env.PATH, HOME: workspace, AMC_SESSION_STORE: "sqlite" }
    });
    let stdout = "", stderr = "";
    const timer = setTimeout(() => child.kill("SIGKILL"), 15_000);
    child.stdout.on("data", chunk => { stdout += String(chunk); if (stdout.length > 100_000) child.kill("SIGKILL"); });
    child.stderr.on("data", chunk => { stderr += String(chunk); if (stderr.length > 100_000) child.kill("SIGKILL"); });
    child.once("error", error => { clearTimeout(timer); reject(error); });
    child.once("close", exit => { clearTimeout(timer); done({ exit, stdout, stderr }); });
  });
  expect(result.exit, result.stderr).toBe(0);
  const loaded = JSON.parse(result.stdout) as { pid: number; ids: string[]; verification: { payloads: string } };
  expect(loaded.pid).not.toBe(process.pid); expect(loaded.ids).toHaveLength(6);
  expect(loaded.verification.payloads).toBe("not-read");
}, 20_000);

function afterRows(mutate: () => void) {
  const original = SqliteSessionEventStore.prototype.readAllEvents;
  vi.spyOn(SqliteSessionEventStore.prototype, "readAllEvents").mockImplementation(function (this: SqliteSessionEventStore) {
    const rows = original.call(this); mutate(); return rows;
  });
}
function siblingChat(sessionId: string): SessionService {
  const sibling = new SessionService(workspace);
  sibling.open({ sessionId, agentId: "default", harnessVersion: "fixture",
    compositionDigest: sha256Hex("second"), policyDigest: sha256Hex("policy") });
  sibling.startTurn({ trigger: "user" });
  sibling.recordUserMessage("a second fictional note");
  sibling.endTurn({ reason: "complete" });
  sibling.sealTurn();
  return sibling;
}
const load = (sessionId: string, requireSealed = true) => loadSessionEventHistory({ workspace, sessionId, requireSealed });

test("a sibling sealing between event and lifecycle reads is left out whole, never a forged seal", () => {
  const quiet = load("cold-subject"), sibling = siblingChat("parallel-draft");
  afterRows(() => { sibling.close({ reason: "concurrent close" }); });
  expect(load("cold-subject").historySha256).toBe(quiet.historySha256);
  vi.restoreAllMocks();
  for (const id of ["cold-subject", "parallel-draft"]) {
    const result = load(id);
    expect(result.events.at(-1)?.event_type).toBe("session/close");
    expect(result.events.every(row => row.session_id === id)).toBe(true);
  }
});
test("rows that another chat adds during a read change nothing in it, and the next read has them", () => {
  const before = loadSessionEventHistory({ workspace });
  afterRows(() => { siblingChat("busy-chat").disposeWithoutClosing(); });
  const during = loadSessionEventHistory({ workspace });
  expect([during.historySha256, during.storeHeadEventHash]).toEqual([before.historySha256, before.storeHeadEventHash]);
  vi.restoreAllMocks();
  expect(load("busy-chat", false).events.map(row => row.event_type)).toContain("user/message");
});
test.each([
  ["cut", (db: Database.Database) => db.prepare("DELETE FROM evidence_events WHERE rowid = (SELECT max(rowid) FROM evidence_events)").run()],
  ["cut in the middle", (db: Database.Database) => db.prepare("DELETE FROM evidence_events WHERE rowid = (SELECT min(rowid) + 1 FROM evidence_events)").run()],
  ["rewritten", (db: Database.Database) => db.prepare("UPDATE evidence_events SET event_hash = ? WHERE rowid = (SELECT max(rowid) FROM evidence_events)").run("0".repeat(64))]
])("rows that were read and are then %s refuse the whole read", (_what, damage) => {
  afterRows(() => {
    const db = new Database(database);
    try {
      for (const name of db.prepare("SELECT name FROM sqlite_master WHERE type = 'trigger'").pluck().all() as string[]) db.exec(`DROP TRIGGER "${name}"`);
      damage(db);
    } finally { db.close(); }
  });
  expect(() => loadSessionEventHistory({ workspace })).toThrow("CHANGED");
});
test("a database put in place of the one that was read refuses the whole read", () => {
  afterRows(() => { const copy = `${database}.copy`; copyFileSync(database, copy); renameSync(copy, database); });
  expect(() => loadSessionEventHistory({ workspace })).toThrow("CHANGED");
});
test("a check that fails while others write says that the store moved. It says damaged only when the store stands still", () => {
  const db = new Database(database);
  for (const name of db.prepare("SELECT name FROM sqlite_master WHERE type = 'trigger'").pluck().all() as string[]) db.exec(`DROP TRIGGER "${name}"`);
  db.prepare("UPDATE evidence_events SET event_hash = ? WHERE rowid = 2").run("0".repeat(64)); db.close();
  afterRows(() => { const other = new Database(database); other.exec("CREATE TABLE elsewhere (n)"); other.close(); });
  expect(() => loadSessionEventHistory({ workspace })).toThrow("CHANGED");
  vi.restoreAllMocks();
  expect(() => loadSessionEventHistory({ workspace })).toThrow("TAMPERED");
});
test("a stray byte behind the WAL is no row and changes nothing that was read", () => {
  const quiet = load("cold-subject");
  afterRows(() => appendFileSync(wal, Buffer.from([1])));
  expect(load("cold-subject").historySha256).toBe(quiet.historySha256);
});
test("replacement of an already empty WAL remains a changed-history refusal", () => {
  writeFileSync(wal, Buffer.alloc(0));
  afterRows(() => { unlinkSync(wal); writeFileSync(wal, Buffer.alloc(0)); });
  expect(() => loadSessionEventHistory({ workspace })).toThrow("CHANGED");
});
test("empty WAL creation cannot hide a simultaneous backend-marker replacement", () => {
  const marker = join(workspace, ".amc/session-store.json");
  afterRows(() => { const bytes = readFileSync(marker); unlinkSync(marker); writeFileSync(marker, bytes); });
  expect(() => loadSessionEventHistory({ workspace })).toThrow("CHANGED");
});
