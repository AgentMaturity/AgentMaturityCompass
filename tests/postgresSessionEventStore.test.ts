import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Worker } from "node:worker_threads";
import Database from "better-sqlite3";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import * as blobState from "../src/keys/blobIndexState.js";
import { withRestoreLock } from "../src/lifecycle/restoreLock.js";
import { initWorkspace } from "../src/workspace.js";
import { storeEncryptedBlob } from "../src/storage/blobs/blobStore.js";
import { verifyBlobStore } from "../src/storage/blobs/blobVerify.js";
import { getPublicKeyPem, verifyHexDigest } from "../src/crypto/keys.js";
import { openSessionEventStore, readSessionStoreMarker } from "../src/persistence/openSessionEventStore.js";
import { migrateSqliteToPostgres } from "../src/persistence/postgres/postgresMigration.js";
import { verifySignedMigrationReceipt } from "../src/ledger/signedMigrationReceipt.js";
import { verifyLedgerIntegrity } from "../src/ledger/ledgerVerification.js";
import { openLedger } from "../src/ledger/ledger.js";
import { GLOBAL_GENESIS } from "../src/persistence/sessionEventRows.js";
import { ensurePostgresChainId, PostgresSessionEventStore } from "../src/persistence/postgres/postgresSessionEventStore.js";
import { postgresChainProblems, recordSignedPostgresHead, signPostgresHead } from "../src/persistence/postgres/postgresHead.js";
import { ensurePostgresSchema, POSTGRES_MIRROR_TABLES } from "../src/persistence/postgres/postgresSchema.js";
import { POSTGRES_URL_FILE_ENV, PostgresStatementError, readPostgresUrl, setDefaultPostgresDriver, SyncPgClient } from "../src/persistence/postgres/syncPgClient.js";
import type { SessionEventStore } from "../src/persistence/sessionEventStore.js";
import { verifyAlternateBackendEvidence } from "../src/ledger/alternateBackendVerification.js";
import { verifyAgentRun } from "../src/agent/runReport.js";
import { readBudgetEvents } from "../src/budgets/nativeBudgetUsage.js";
import { readNativeSessionEvents } from "../src/session/readNativeSessionEvents.js";
import { verifyStoredSessionEvents } from "../src/persistence/sessionStoreVerification.js";
import { embedEnvelope, SESSION_GENESIS } from "../src/session/sessionTypes.js";
import { decodeSessionSeal } from "../src/trust/sessionSealFormat.js";
import { sha256Hex } from "../src/utils/hash.js";
import {
  compareBackendDeterminism,
  runSessionStoreConformance,
  type ConformanceBackend,
  type ConformanceWorkspace
} from "../src/persistence/conformance/sessionStoreConformance.js";

/**
 * The Postgres backend held to the shared session-store conformance suite.
 *
 * No Postgres server runs here, and `pg` is not a dependency, so the store
 * drives a `pg`-shaped fake backed by SQLite (tests/fixtures/fake-pg) through
 * the real worker-thread bridge. What this proves: the store's SQL, its
 * locking and fork guards, its fail-closed paths and its synchronous bridge.
 * What it cannot prove: behaviour against a real Postgres and a real
 * failover. That run is docs/runbooks/POSTGRES_FAILOVER.md, pending for Sid.
 */
const FAKE_PG = fileURLToPath(new URL("./fixtures/fake-pg/index.cjs", import.meta.url));
const TIMEOUT_MS = 120_000;
const priorUrlFile = process.env[POSTGRES_URL_FILE_ENV];
const scratch: string[] = [];

afterEach(() => {
  if (priorUrlFile === undefined) delete process.env[POSTGRES_URL_FILE_ENV];
  else process.env[POSTGRES_URL_FILE_ENV] = priorUrlFile;
  for (const dir of scratch.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function pgDir(workspace: string): string {
  return join(workspace, ".test-pg");
}

function dbFile(workspace: string): string {
  return join(pgDir(workspace), "db.sqlite");
}

function writeUrl(workspace: string, query = "sslmode=verify-full"): string {
  const file = join(pgDir(workspace), "url");
  writeFileSync(file, `postgres://amc@db.example/amc?${query}&fakeSqlite=${encodeURIComponent(dbFile(workspace))}\n`, { mode: 0o600 });
  return file;
}

/** `witnessing: false` for a conformance scratch, whose chain must start empty as the migration's parity scratch does. */
function makeWorkspace(witnessing?: false): ConformanceWorkspace {
  const workspace = mkdtempSync(join(tmpdir(), "amc-pg-store-"));
  initWorkspace({ workspacePath: workspace, agentId: "default", trustBoundaryMode: "isolated", witnessing });
  mkdirSync(pgDir(workspace));
  return { workspace, dispose: () => rmSync(workspace, { recursive: true, force: true }) };
}

function workspace(): string {
  const created = makeWorkspace();
  scratch.push(created.workspace);
  writeUrl(created.workspace);
  return created.workspace;
}

it("a cold Postgres writer and the blob check reject an older signed pair missing retained content", () => {
  const ws = workspace(), sessionId = "postgres-blob-history";
  process.env[POSTGRES_URL_FILE_ENV] = join(pgDir(ws), "url");
  setDefaultPostgresDriver(FAKE_PG);
  try {
    storeEncryptedBlob(ws, Buffer.from("earlier"));
    const path = join(ws, ".amc/blobs/index.jsonl");
    const pair = () => [readFileSync(path), readFileSync(path + ".sig")] as const;
    const restore = ([index, signature]: ReturnType<typeof pair>) => {
      writeFileSync(path, index);
      writeFileSync(path + ".sig", signature);
    };
    const original = pair();
    const store = openSessionEventStore(ws, "postgres");
    try {
      store.startSession({ sessionId, runtime: "unknown", binaryPath: "fixture", binarySha256: "a".repeat(64) });
      store.appendSessionEvent({ sessionId, runtime: "unknown", eventType: "audit", payload: "retained", meta: {} });
      store.sealSession(sessionId);
    } finally { store.close(); }
    const full = pair();
    expect(verifyBlobStore(ws)).toMatchObject({ ok: true, checkedBlobRefs: 1 });
    restore(original);
    try {
      expect(verifyBlobStore(ws).errors.join(" ")).toMatch(/signed index/);
      expect(() => {
        const next = openSessionEventStore(ws, "postgres");
        try {
          const sessionId = "another";
          next.startSession({ sessionId, runtime: "unknown", binaryPath: "fixture", binarySha256: "a".repeat(64) });
          next.appendSessionEvent({ sessionId, runtime: "unknown", eventType: "audit", payload: "fail closed", meta: {} });
        } finally { next.close(); }
      }).toThrow(/signed index|continuity/i);
      expect(pair()).toEqual(original);
    } finally { restore(full); }
    expect(verifyBlobStore(ws).ok).toBe(true);
  } finally { setDefaultPostgresDriver("pg"); }
}, TIMEOUT_MS);

it("keeps the workspace in use until both Postgres writers close", () => {
  const ws = workspace(), stage = workspace();
  const first = openPg(ws), second = openPg(ws);
  const swap = () => withRestoreLock(ws, stage, () => "ready");
  try {
    expect(swap).toThrow(/still open|stop.*writer/i);
    first.close();
    expect(swap).toThrow(/still open|stop.*writer/i);
    second.close();
    expect(swap()).toBe("ready");
    withRestoreLock(ws, stage, () => expect(() => openPg(ws)).toThrow(/restore owns/));
    expect(swap()).toBe("ready");
  } finally { first.close(); second.close(); }
}, TIMEOUT_MS);

it("Postgres writes session-bound seals for both nonempty and rowless sessions", () => {
  const ws = workspace();
  const store = openPg(ws);
  try {
    for (const [sessionId, empty] of [["seal-with-tail", false], ["seal-without-tail", true]] as const) {
      store.startSession({ sessionId, runtime: "unknown", binaryPath: "pg-test", binarySha256: sha256Hex("seal-fixture") });
      const tail = empty ? null : store.appendSessionEvent({ sessionId, runtime: "unknown", eventType: "audit", meta: {} }).eventHash;
      const seal = store.sealSession(sessionId);
      const decoded = decodeSessionSeal(seal.sealSig);
      expect(decoded?.version).toBe(2);
      expect(verifyHexDigest(sha256Hex(JSON.stringify(["amc.session-seal", 2, sessionId, tail])), decoded!.signature,
        getPublicKeyPem(ws, "monitor"))).toBe(true);
      expect(store.readSessionRecord(sessionId)?.session_seal_sig).toBe(seal.sealSig);
    }
  } finally { store.close(); }
}, TIMEOUT_MS);

function openPg(ws: string, options: { readOnly?: boolean; timeoutMs?: number } = {}): PostgresSessionEventStore {
  process.env[POSTGRES_URL_FILE_ENV] = join(pgDir(ws), "url");
  return new PostgresSessionEventStore(ws, {
    readOnly: options.readOnly ?? false,
    pg: { driverModule: FAKE_PG, ...(options.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}) }
  });
}

const postgresBackend: ConformanceBackend = {
  backendId: "postgres",
  createWorkspace: () => {
    const created = makeWorkspace(false);
    writeUrl(created.workspace);
    return created;
  },
  open: (ws) => openPg(ws),
  openReadOnly: (ws) => openPg(ws, { readOnly: true })
};

const sqliteBackend: ConformanceBackend = {
  backendId: "sqlite",
  createWorkspace: () => makeWorkspace(false),
  open: (ws) => openSessionEventStore(ws, "sqlite"),
  openReadOnly: (ws) => openSessionEventStore(ws, "sqlite", { readOnly: true })
};

/** One spine-shaped append: the envelope chains on the session's previous event. */
function append(store: SessionEventStore, sessionId: string, seq: number, prev: string, id?: string) {
  return store.appendSessionEvent({
    sessionId,
    runtime: "amc",
    eventType: seq === 0 ? "session/open" : "user/message",
    meta: embedEnvelope({ note: "pg" }, {
      v: 1, sessionId, seq, prevSessionEventHash: prev, turn: null, step: null, surface: { op: "none" }, synthetic: false
    }),
    ...(id !== undefined ? { id } : {}),
    ...(seq === 0 ? {} : { payload: `message ${seq}` })
  });
}

function appendAudit(store: SessionEventStore, sessionId: string, id: string, payload?: string | Buffer) {
  return store.appendSessionEvent({ id, sessionId, runtime: "unknown", eventType: "audit", meta: {},
    ...(payload === undefined ? {} : { payload }) });
}

function startedStore(ws: string, sessionId: string): PostgresSessionEventStore {
  const store = openPg(ws);
  store.startSession({ sessionId, runtime: "amc", binaryPath: "pg-test", binarySha256: sha256Hex("pg-test") });
  return store;
}

describe("Postgres session store: shared conformance", () => {
  it("passes every conformance case", () => {
    const report = runSessionStoreConformance(postgresBackend);
    expect(report.failed).toEqual([]);
    expect(report.ok).toBe(true);
  }, TIMEOUT_MS);

  it("produces the same event hashes as SQLite for identical input", () => {
    const parity = compareBackendDeterminism([sqliteBackend, postgresBackend]);
    expect(parity.errors).toEqual([]);
    expect(parity.eventHashes.postgres).toEqual(parity.eventHashes.sqlite);
  }, TIMEOUT_MS);
});

describe("Postgres session store: one writer per chain", () => {
  it("refuses a forked row at the database (UNIQUE chain_id, prev_event_hash)", () => {
    const ws = workspace();
    const store = startedStore(ws, "s-fork");
    const first = append(store, "s-fork", 0, SESSION_GENESIS);
    append(store, "s-fork", 1, first.eventHash);
    store.close();
    const db = new Database(dbFile(ws));
    try {
      const row = db.prepare("SELECT * FROM evidence_events ORDER BY chain_seq DESC LIMIT 1").get() as Record<string, unknown>;
      // A second writer that read the same head would write a sibling of the last row.
      const sibling = { ...row, id: "forked-row", chain_seq: 99, event_hash: "f".repeat(64) };
      const columns = Object.keys(sibling);
      expect(() => db.prepare(`INSERT INTO evidence_events (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`)
        .run(...columns.map((c) => sibling[c as keyof typeof sibling]))).toThrow(/UNIQUE/);
    } finally {
      db.close();
    }
  }, TIMEOUT_MS);

  it("two writers on one chain interleave without forking", () => {
    const ws = workspace();
    const a = startedStore(ws, "s-a");
    const b = openPg(ws);
    b.startSession({ sessionId: "s-b", runtime: "amc", binaryPath: "pg-test", binarySha256: sha256Hex("b") });
    const a0 = append(a, "s-a", 0, SESSION_GENESIS);
    const b0 = append(b, "s-b", 0, SESSION_GENESIS);
    append(a, "s-a", 1, a0.eventHash);
    append(b, "s-b", 1, b0.eventHash);
    const rows = a.readAllEvents();
    expect(rows).toHaveLength(4);
    expect(new Set(rows.map((row) => row.prev_event_hash)).size).toBe(4);
    expect(verifyStoredSessionEvents(ws, rows).errors).toEqual([]);
    a.close();
    b.close();
  }, TIMEOUT_MS);

  it("keeps two workspaces' chains apart in one database", () => {
    const one = workspace();
    const two = workspace();
    // Point the second workspace at the first one's database file.
    writeFileSync(join(pgDir(two), "url"), `postgres://amc@db.example/amc?sslmode=verify-full&fakeSqlite=${encodeURIComponent(dbFile(one))}\n`, { mode: 0o600 });
    const s1 = startedStore(one, "s-1");
    append(s1, "s-1", 0, SESSION_GENESIS);
    const s2 = startedStore(two, "s-2");
    append(s2, "s-2", 0, SESSION_GENESIS);
    expect(s1.readAllEvents().map((row) => row.session_id)).toEqual(["s-1"]);
    expect(s2.readAllEvents().map((row) => row.session_id)).toEqual(["s-2"]);
    s1.close();
    s2.close();
  }, TIMEOUT_MS);
});

describe("Postgres session store: failover and retries fail closed", () => {
  it("a lost primary fails the append with a typed error, writes nothing, and appends resume after promotion", () => {
    const ws = workspace();
    const store = startedStore(ws, "s-failover");
    const first = append(store, "s-failover", 0, SESSION_GENESIS);
    writeFileSync(`${dbFile(ws)}.down`, "");
    expect(() => append(store, "s-failover", 1, first.eventHash)).toThrow(/Postgres session store unavailable/);
    // The first failure dropped the connection, so this call is refused at connect, before anything is sent.
    let refused: { code?: string; message?: string } | null = null;
    try {
      append(store, "s-failover", 1, first.eventHash);
    } catch (error) {
      refused = error as { code?: string; message?: string };
    }
    expect(refused?.code).toBe("POSTGRES_UNAVAILABLE");
    expect(refused?.message).toMatch(/No row was written/);
    unlinkSync(`${dbFile(ws)}.down`);
    const resumed = append(store, "s-failover", 1, first.eventHash);
    const rows = store.readAllEvents();
    expect(rows.map((row) => row.id)).toEqual([first.id, resumed.id]);
    expect(rows[1]?.prev_event_hash).toBe(first.eventHash);
    expect(verifyStoredSessionEvents(ws, rows).errors).toEqual([]);
    store.close();
  }, TIMEOUT_MS);

  it("a retry after a lost commit reply returns the committed row instead of a duplicate", () => {
    const ws = workspace();
    const store = startedStore(ws, "s-retry");
    const first = append(store, "s-retry", 0, SESSION_GENESIS);
    writeFileSync(`${dbFile(ws)}.drop-after-commit`, "");
    // The commit landed, so the error must not claim that nothing was written.
    expect(() => append(store, "s-retry", 1, first.eventHash, "pinned-id")).toThrow(/unavailable.*outcome of the statement in flight is unknown/);
    const retried = append(store, "s-retry", 1, first.eventHash, "pinned-id");
    const rows = store.readAllEvents();
    expect(rows.map((row) => row.id)).toEqual([first.id, "pinned-id"]);
    expect(retried.eventHash).toBe(rows[1]?.event_hash);
    // A different event under the same id is still a duplicate.
    expect(() => append(store, "s-retry", 2, retried.eventHash, "pinned-id")).toThrow(/duplicate event id/);
    store.close();
  }, TIMEOUT_MS);

  it.each([false, true])("after a lost first commit a retry authenticates the event and the next append works (reopen=%s)", reopen => {
    const ws = workspace(), sessionId = "first-unknown";
    let store = startedStore(ws, sessionId);
    const add = (id: string) => appendAudit(store, sessionId, id);
    try {
      writeFileSync(dbFile(ws) + ".drop-after-commit", "");
      expect(() => add("first")).toThrow(/outcome of the statement in flight is unknown/);
      if (reopen) { store.close(); store = openPg(ws); }
      const first = add("first");
      expect(store.readAllEvents().map(row => row.id)).toEqual(["first"]);
      expect(JSON.parse(readFileSync(join(ws, ".amc/postgres-store-head.json"), "utf8")))
        .toMatchObject({ headSeq: 1, headHash: first.eventHash });
      const second = add("second");
      expect(store.readAllEvents().map(row => row.id)).toEqual(["first", "second"]);
      expect(add("first")).toEqual(first);
      expect(JSON.parse(readFileSync(join(ws, ".amc/postgres-store-head.json"), "utf8")))
        .toMatchObject({ headSeq: 2, headHash: second.eventHash });
      expect(add("third").id).toBe("third");
    } finally { store.close(); }
  }, TIMEOUT_MS);

  it("a demoted primary (SQLSTATE 25006) refuses the statement, and the error says no row was written", () => {
    const ws = workspace();
    const store = startedStore(ws, "s-demoted");
    const first = append(store, "s-demoted", 0, SESSION_GENESIS);
    writeFileSync(`${dbFile(ws)}.read-only`, "");
    expect(() => append(store, "s-demoted", 1, first.eventHash)).toThrow(/unavailable.*read-only transaction.*No row was written/);
    unlinkSync(`${dbFile(ws)}.read-only`);
    append(store, "s-demoted", 1, first.eventHash);
    expect(store.readAllEvents()).toHaveLength(2);
    store.close();
  }, TIMEOUT_MS);

  it("a hung server times out, and the store reconnects on the next call", () => {
    const ws = workspace();
    const store = openPg(ws, { timeoutMs: 400 });
    store.startSession({ sessionId: "s-hang", runtime: "amc", binaryPath: "pg-test", binarySha256: sha256Hex("hang") });
    writeFileSync(`${dbFile(ws)}.hang`, "");
    expect(() => append(store, "s-hang", 0, SESSION_GENESIS)).toThrow(/no reply within 400 ms.*outcome of the statement in flight is unknown/);
    unlinkSync(`${dbFile(ws)}.hang`);
    append(store, "s-hang", 0, SESSION_GENESIS);
    expect(store.readAllEvents()).toHaveLength(1);
    store.close();
  }, TIMEOUT_MS);

  it("a stale Atomics.notify wakeup while a query is in flight does not falsely time out", async () => {
    const ws = workspace();
    process.env[POSTGRES_URL_FILE_ENV] = join(pgDir(ws), "url");
    const client = new SyncPgClient(readPostgresUrl(), { driverModule: FAKE_PG, timeoutMs: 2_000 });
    const control = new Int32Array(new SharedArrayBuffer(8));
    let nudger: Worker | null = null;
    try {
      expect(client.query("SELECT 0 AS n").rows).toEqual([{ n: 0 }]);
      const shared = (client as unknown as { shared: Int32Array }).shared;
      nudger = new Worker(
        `const { workerData } = require("node:worker_threads");
         Atomics.store(workerData.control, 0, 1);
         Atomics.notify(workerData.control, 0);
         while (Atomics.load(workerData.control, 1) === 0) Atomics.notify(workerData.shared, 0);`,
        { eval: true, workerData: { shared, control } }
      );
      Atomics.wait(control, 0, 0, 2_000);
      for (let i = 1; i <= 100; i += 1) {
        expect(client.query("SELECT $1 AS n", [i]).rows).toEqual([{ n: i }]);
      }
    } finally {
      Atomics.store(control, 1, 1);
      if (nudger !== null) await nudger.terminate();
      client.close();
    }
  }, TIMEOUT_MS);

  it("a read-only open takes no lock and creates nothing", () => {
    const ws = workspace();
    const reader = openPg(ws, { readOnly: true });
    expect(reader.readAllEvents()).toEqual([]);
    reader.close();
    const writer = startedStore(ws, "s-ro");
    append(writer, "s-ro", 0, SESSION_GENESIS);
    const live = openPg(ws, { readOnly: true });
    expect(live.readAllEvents()).toHaveLength(1);
    live.close();
    writer.close();
  }, TIMEOUT_MS);

  it("refuses a writer whose stored history was edited", () => {
    const ws = workspace();
    const store = startedStore(ws, "s-tamper");
    append(store, "s-tamper", 0, SESSION_GENESIS);
    store.close();
    const db = new Database(dbFile(ws));
    db.prepare("UPDATE evidence_events SET meta_json = replace(meta_json, 'pg', 'PG')").run();
    db.close();
    expect(() => openPg(ws)).toThrow(/existing history failed authentication/);
  }, TIMEOUT_MS);
});

describe("Postgres session store: connection policy", () => {
  it("refuses a connection string without sslmode=verify-full before connecting", () => {
    const ws = workspace();
    writeUrl(ws, "sslmode=require");
    expect(() => openPg(ws)).toThrow(/sslmode=verify-full/);
  });

  it("refuses a connection string file readable by others", () => {
    if (process.platform === "win32") return;
    const ws = workspace();
    chmodSync(writeUrl(ws), 0o644);
    expect(() => openPg(ws)).toThrow(/chmod 600/);
  });

  it("refuses when no connection string file is named", () => {
    const ws = workspace();
    delete process.env[POSTGRES_URL_FILE_ENV];
    expect(() => new PostgresSessionEventStore(ws, { pg: { driverModule: FAKE_PG } })).toThrow(/AMC_POSTGRES_URL_FILE/);
  });

  it.each(["md5", "cleartext", "trust"])("refuses a server that authenticates with %s instead of SCRAM", (auth) => {
    const ws = workspace();
    writeUrl(ws, `sslmode=verify-full&fakeAuth=${auth}`);
    expect(() => openPg(ws)).toThrow(/SCRAM/);
  }, TIMEOUT_MS);

  it("refuses a connection that is not TLS", () => {
    const ws = workspace();
    writeUrl(ws, "sslmode=verify-full&fakeTls=off");
    expect(() => openPg(ws)).toThrow(/SCRAM over TLS/);
  }, TIMEOUT_MS);

  it("refuses clearly when the pg driver is not installed", () => {
    const ws = workspace();
    process.env[POSTGRES_URL_FILE_ENV] = join(pgDir(ws), "url");
    expect(() => new PostgresSessionEventStore(ws, { pg: { driverModule: "amc-no-such-pg-driver" } }))
      .toThrow(/optional "amc-no-such-pg-driver" driver, which is not installed/);
  });
});

describe("Postgres mirror table declarations", () => {
  it("declares the ledger tables the spec names, each with columns and a SQLite reader", () => {
    expect(POSTGRES_MIRROR_TABLES.map((table) => table.name).slice(0, 3)).toEqual(["evidence_events", "sessions", "runs"]);
    for (const table of POSTGRES_MIRROR_TABLES) {
      expect(table.ddl.length).toBeGreaterThan(0);
      expect(table.columns.length).toBeGreaterThan(0);
      expect(table.sqliteSelect).toMatch(new RegExp(`FROM ${table.name}\\b`));
    }
  });
});

describe("amc evidence-stores migrate --to postgres", () => {
  /** A SQLite workspace with one sealed session written through the store, as the spine writes it. */
  function sqliteWorkspace(): string {
    const ws = workspace();
    const sqlite = openSessionEventStore(ws, "sqlite");
    sqlite.startSession({ sessionId: "s-old", runtime: "amc", binaryPath: "pg-test", binarySha256: sha256Hex("old") });
    let prev = SESSION_GENESIS;
    for (const seq of [0, 1]) {
      prev = sqlite.appendSessionEvent({
        sessionId: "s-old", runtime: "amc", eventType: seq === 0 ? "session/open" : "session/close",
        meta: embedEnvelope({}, { v: 1, sessionId: "s-old", seq, prevSessionEventHash: prev, turn: null, step: null, surface: { op: "none" }, synthetic: false })
      }).eventHash;
    }
    sqlite.sealSession("s-old");
    sqlite.close();
    process.env[POSTGRES_URL_FILE_ENV] = join(pgDir(ws), "url");
    return ws;
  }

  it("a migrated empty payload stays distinct from omission after pruning or inline storage", () => {
    const ws = sqliteWorkspace(), sessionId = "payload-migration";
    const ledger = openLedger(ws);
    try {
      ledger.startSession({ sessionId, runtime: "amc", binaryPath: "pg-test", binarySha256: sha256Hex("old") });
      for (const id of ["pruned", "inline"]) {
        ledger.appendEvidence({ id, sessionId, runtime: "unknown", eventType: "audit", meta: {}, payload: "", inline: id === "inline" });
      }
      ledger.sealSession(sessionId);
      ledger.pruneEventPayloadColumns(["pruned"], Date.now());
    } finally { ledger.close(); }
    migrateSqliteToPostgres(ws, { pg: { driverModule: FAKE_PG } });
    const store = openPg(ws);
    try {
      for (const id of ["pruned", "inline"]) {
        const original = store.readAllEvents().find(row => row.id === id)!;
        expect(original.payload_path).toBeNull();
        expect(appendAudit(store, sessionId, id, "").eventHash).toBe(original.event_hash);
        expect(() => appendAudit(store, sessionId, id)).toThrow(/duplicate event id/);
      }
    } finally { store.close(); }
  }, TIMEOUT_MS);

  it("copies the history, proves parity, signs a receipt, pins postgres, and the chain continues from the SQLite head", () => {
    const ws = sqliteWorkspace();
    const result = migrateSqliteToPostgres(ws, { pg: { driverModule: FAKE_PG } });
    expect(result.receipt.postgresChainHead).toBe(result.receipt.sqliteChainHead);
    // s-old and the WITNESSING_ENABLED marker's session, which the copy carries over.
    expect(result.receipt.rowsCopied).toMatchObject({ evidence_events: expect.any(Number), sessions: 2, runs: 0 });
    expect(result.receipt.determinism.ok).toBe(true);
    expect(verifySignedMigrationReceipt(ws, result.receiptPath)).toBe(true);
    expect(readSessionStoreMarker(ws)).toBe("postgres");

    const store = startedStore(ws, "s-new");
    const next = append(store, "s-new", 0, SESSION_GENESIS);
    const rows = store.readAllEvents();
    expect(rows.find((row) => row.id === next.id)?.prev_event_hash).toBe(result.receipt.sqliteChainHead);
    expect(verifyStoredSessionEvents(ws, rows).errors).toEqual([]);
    store.close();

    expect(() => migrateSqliteToPostgres(ws, { pg: { driverModule: FAKE_PG } })).toThrow(/only a SQLite workspace can migrate/);
  }, TIMEOUT_MS);

  it("refuses to merge into a Postgres chain that already holds rows, and leaves the workspace on SQLite", () => {
    const ws = sqliteWorkspace();
    ensurePostgresChainId(ws);
    const store = openPg(ws);
    store.startSession({ sessionId: "s-pg", runtime: "amc", binaryPath: "pg-test", binarySha256: sha256Hex("pg") });
    append(store, "s-pg", 0, SESSION_GENESIS);
    store.close();
    expect(() => migrateSqliteToPostgres(ws, { pg: { driverModule: FAKE_PG } })).toThrow(/never merges chains/);
    expect(readSessionStoreMarker(ws)).toBe("sqlite");
  }, TIMEOUT_MS);

  it("refuses to copy a SQLite history that fails authentication", () => {
    const ws = sqliteWorkspace();
    const db = new Database(join(ws, ".amc", "evidence.sqlite"));
    for (const { name } of db.prepare("SELECT name FROM sqlite_master WHERE type = 'trigger' AND tbl_name = 'evidence_events'").all() as { name: string }[]) {
      db.exec(`DROP TRIGGER ${name}`);
    }
    db.prepare("UPDATE evidence_events SET ts = ts + 1 WHERE event_type = 'session/open'").run();
    db.close();
    expect(() => migrateSqliteToPostgres(ws, { pg: { driverModule: FAKE_PG } })).toThrow(/SQLite history failed authentication; nothing was copied/);
    expect(readSessionStoreMarker(ws)).toBe("sqlite");
  }, TIMEOUT_MS);

  /** Every file under `.amc`, by content, but SQLite's shared-memory index, which any reader may rewrite. */
  function amcBytes(ws: string): Record<string, string> {
    const root = join(ws, ".amc");
    return Object.fromEntries((readdirSync(root, { recursive: true }) as string[]).sort()
      .filter((path) => statSync(join(root, path)).isFile() && !path.endsWith("-shm")).map((path) => [path, sha256Hex(readFileSync(join(root, path)))]));
  }

  /** Every row the fake server holds under `chainId`, the mirror head row with it. */
  function chainRows(ws: string, chainId: string): Record<string, unknown[]> {
    const db = new Database(dbFile(ws), { readonly: true });
    try {
      return Object.fromEntries([...POSTGRES_MIRROR_TABLES.map((table) => table.name), "amc_ledger_mirror_log", "amc_chain_heads"].map((table) =>
        [table, db.prepare(`SELECT * FROM ${table} WHERE chain_id IN (?, ?) ORDER BY 1, 2`).all(chainId, `${chainId}/ledger-mirror`)]));
    } finally {
      db.close();
    }
  }

  /** The copy's rows anywhere on the server: s-old is only ever written by the copy. */
  function copiedRows(ws: string): number {
    const db = new Database(dbFile(ws), { readonly: true });
    try {
      return ["evidence_events", "sessions"].reduce((sum, table) => sum + (db.prepare(`SELECT count(*) AS n FROM ${table} WHERE session_id = 's-old'`).get() as { n: number }).n, 0);
    } finally {
      db.close();
    }
  }

  function withSchema(ws: string, run: (db: Database.Database) => void): void {
    const client = new SyncPgClient(readPostgresUrl(), { driverModule: FAKE_PG });
    try { ensurePostgresSchema(client); } finally { client.close(); }
    const db = new Database(dbFile(ws));
    try { run(db); } finally { db.close(); }
  }

  it.each([false, true])("a copy that does not read back as written rolls back whole (chain id recorded beforehand: %s), and the run after the fault is fixed succeeds", (recorded) => {
    const ws = sqliteWorkspace();
    const chainId = recorded ? ensurePostgresChainId(ws) : null;
    withSchema(ws, (db) => db.exec(`CREATE TRIGGER skew AFTER INSERT ON evidence_events WHEN NEW.session_id = 's-old'
      BEGIN UPDATE evidence_events SET ts = ts + 1 WHERE chain_id = NEW.chain_id AND id = NEW.id; END`));
    const before = amcBytes(ws);
    const rowsBefore = chainId === null ? null : chainRows(ws, chainId);
    expect(() => migrateSqliteToPostgres(ws, { pg: { driverModule: FAKE_PG } })).toThrow(/rows differ from the SQLite rows/);
    expect(amcBytes(ws)).toEqual(before);
    expect(copiedRows(ws)).toBe(0);
    if (chainId !== null) expect(chainRows(ws, chainId)).toEqual(rowsBefore);
    expect(readSessionStoreMarker(ws)).toBe("sqlite");

    withSchema(ws, (db) => db.exec("DROP TRIGGER skew"));
    const result = migrateSqliteToPostgres(ws, { pg: { driverModule: FAKE_PG } });
    if (chainId !== null) expect(result.receipt.chainId).toBe(chainId);
    expect(readSessionStoreMarker(ws)).toBe("postgres");
  }, TIMEOUT_MS);

  it("a refused merge leaves the workspace's .amc bytes and the chain it found unchanged", () => {
    const ws = sqliteWorkspace();
    const chainId = ensurePostgresChainId(ws);
    const store = openPg(ws);
    store.startSession({ sessionId: "s-pg", runtime: "amc", binaryPath: "pg-test", binarySha256: sha256Hex("pg") });
    append(store, "s-pg", 0, SESSION_GENESIS);
    store.close();
    const before = amcBytes(ws);
    const rowsBefore = chainRows(ws, chainId);
    expect(() => migrateSqliteToPostgres(ws, { pg: { driverModule: FAKE_PG } })).toThrow(/never merges chains/);
    expect(amcBytes(ws)).toEqual(before);
    expect(chainRows(ws, chainId)).toEqual(rowsBefore);
  }, TIMEOUT_MS);

  it("a committed copy whose chain head row was rewound since is not resumed: refused as a merge, nothing written", () => {
    const ws = sqliteWorkspace();
    const chainId = ensurePostgresChainId(ws);
    const head = join(ws, ".amc", "postgres-store-head.json");
    mkdirSync(head);
    expect(() => migrateSqliteToPostgres(ws, { pg: { driverModule: FAKE_PG } })).toThrow();
    rmSync(head, { recursive: true });
    const db = new Database(dbFile(ws));
    db.prepare("UPDATE amc_chain_heads SET head_seq = head_seq - 1 WHERE chain_id = ?").run(chainId);
    db.close();
    const before = amcBytes(ws);
    const rowsBefore = chainRows(ws, chainId);
    expect(() => migrateSqliteToPostgres(ws, { pg: { driverModule: FAKE_PG } })).toThrow(/never merges chains: the Postgres chain head differs/);
    expect(amcBytes(ws)).toEqual(before);
    expect(chainRows(ws, chainId)).toEqual(rowsBefore);
    expect(readSessionStoreMarker(ws)).toBe("sqlite");
  }, TIMEOUT_MS);

  /** A local write that fails after COMMIT: the signed head's path is a directory, so the atomic rename onto it fails. */
  it.each([
    ["no chain id recorded beforehand", false, false],
    ["a chain id recorded beforehand (the committed copy is proved and kept)", true, false],
    ["SQLite written between the failure and the retry", false, true]
  ])("a local write that fails after COMMIT leaves a state the next run finishes: %s", (_name, recorded, sqliteMoves) => {
    const ws = sqliteWorkspace();
    const chainId = recorded ? ensurePostgresChainId(ws) : null;
    const head = join(ws, ".amc", "postgres-store-head.json");
    mkdirSync(head);
    expect(() => migrateSqliteToPostgres(ws, { pg: { driverModule: FAKE_PG } })).toThrow();
    expect(copiedRows(ws)).toBeGreaterThan(0); // the copy committed
    expect(readSessionStoreMarker(ws)).toBe("sqlite");
    rmSync(head, { recursive: true });
    if (sqliteMoves) {
      const sqlite = openSessionEventStore(ws, "sqlite");
      sqlite.startSession({ sessionId: "s-between", runtime: "amc", binaryPath: "pg-test", binarySha256: sha256Hex("between") });
      append(sqlite, "s-between", 0, SESSION_GENESIS);
      sqlite.close();
    }

    const result = migrateSqliteToPostgres(ws, { pg: { driverModule: FAKE_PG } });
    if (chainId !== null) expect(result.receipt.chainId).toBe(chainId);
    expect(readSessionStoreMarker(ws)).toBe("postgres");
    // A writable open authenticates the chain against the workspace's signed floor.
    const store = startedStore(ws, "s-new");
    const next = append(store, "s-new", 0, SESSION_GENESIS);
    const rows = store.readAllEvents();
    expect(rows.find((row) => row.id === next.id)?.prev_event_hash).toBe(result.receipt.sqliteChainHead);
    expect(rows.some((row) => row.session_id === "s-between")).toBe(sqliteMoves);
    expect(verifyStoredSessionEvents(ws, rows).errors).toEqual([]);
    store.close();
  }, TIMEOUT_MS);

  it("verify reports a Postgres store it cannot read as an error, never as a pass", () => {
    const ws = sqliteWorkspace();
    migrateSqliteToPostgres(ws, { pg: { driverModule: FAKE_PG } });
    writeFileSync(`${dbFile(ws)}.down`, "");
    expect(verifyLedgerIntegrity(ws).errors).toContain("postgres session store could not be read: unreachable, misconfigured or unauthenticated evidence");
  }, TIMEOUT_MS);
});

describe("security review fixes (P2-09d)", () => {
  // Verifiers and read paths open the store without options; point them at the fake.
  beforeAll(() => setDefaultPostgresDriver(FAKE_PG));
  afterAll(() => setDefaultPostgresDriver("pg"));

  /** A workspace pinned to Postgres with one closed, sealed session of three events. */
  function pinnedWorkspace(): string {
    const ws = workspace();
    process.env[POSTGRES_URL_FILE_ENV] = join(pgDir(ws), "url");
    const store = openSessionEventStore(ws, "postgres");
    store.startSession({ sessionId: "s-v", runtime: "amc", binaryPath: "pg-test", binarySha256: sha256Hex("v") });
    let prev = SESSION_GENESIS;
    for (const seq of [0, 1, 2]) {
      prev = store.appendSessionEvent({
        sessionId: "s-v", runtime: "amc", eventType: seq === 0 ? "session/open" : seq === 1 ? "user/message" : "session/close",
        meta: embedEnvelope({}, { v: 1, sessionId: "s-v", seq, prevSessionEventHash: prev, turn: null, step: null, surface: { op: "none" }, synthetic: false }),
        ...(seq === 1 ? { payload: "hello" } : {})
      }).eventHash;
    }
    store.sealSession("s-v");
    store.close();
    return ws;
  }

  function sql(ws: string, statement: string): void {
    const db = new Database(dbFile(ws));
    try { db.exec(statement); } finally { db.close(); }
  }

  it("a database restore while the writer stays open cannot extend or replace signed history", () => {
    const ws = workspace(), sessionId = "interrupted";
    process.env[POSTGRES_URL_FILE_ENV] = join(pgDir(ws), "url");
    const store = openSessionEventStore(ws, "postgres");
    try {
      store.startSession({ sessionId, runtime: "unknown", binaryPath: "fixture", binarySha256: "a".repeat(64) });
      const add = (payload: string) => store.appendSessionEvent({ sessionId, runtime: "unknown", eventType: "audit", payload, meta: {} });
      add("first");
      add("second");
      const index = join(ws, ".amc/blobs/index.jsonl");
      const original = readFileSync(index);
      sql(ws, "DELETE FROM evidence_events WHERE chain_seq = 2; UPDATE amc_chain_heads SET head_seq = 1, head_hash = (SELECT event_hash FROM evidence_events WHERE chain_seq = 1)");
      expect(() => add("substitute")).toThrow(/continuity|signed head|history|authenticated/i);
      expect(readFileSync(index)).toEqual(original);
      expect(store.readAllEvents()).toHaveLength(1);
    } finally { store.close(); }
  }, TIMEOUT_MS);

  it("a successful retry advances the signed floor and even a surviving ID refuses a rewind", () => {
    const ws = workspace(), sessionId = "lost-reply";
    const store = startedStore(ws, sessionId);
    const add = (id: string) => appendAudit(store, sessionId, id);
    try {
      add("one");
      writeFileSync(dbFile(ws) + ".drop-after-commit", "");
      expect(() => add("two")).toThrow(/outcome of the statement in flight is unknown/);
      expect(add("two").id).toBe("two");
      sql(ws, "DELETE FROM evidence_events WHERE chain_seq = 2; UPDATE amc_chain_heads SET head_seq = 1, head_hash = (SELECT event_hash FROM evidence_events WHERE chain_seq = 1)");
      expect(() => add("one")).toThrow(/signed head|history/);
      expect(() => add("three")).toThrow(/signed head|history/);
      expect(store.readAllEvents()).toHaveLength(1);
    } finally { store.close(); }
    expect(() => openPg(ws)).toThrow(/authentication/);
  }, TIMEOUT_MS);

  it("signed imported SQLite row IDs can be sparse but a new Postgres suffix must have consecutive positions", () => {
    const ws = workspace(), sessionId = "sparse-copy";
    const store = startedStore(ws, sessionId);
    const add = (id: string) => appendAudit(store, sessionId, id);
    try {
      const first = add("first");
      // Migration preserves SQLite rowid and signs the final copied position.
      sql(ws, "UPDATE evidence_events SET chain_seq = 17; UPDATE amc_chain_heads SET head_seq = 17");
      recordSignedPostgresHead(ws, ensurePostgresChainId(ws), first.eventHash, 17);
    } finally { store.close(); }
    const reopened = openPg(ws);
    try {
      const addNext = (id: string) => appendAudit(reopened, sessionId, id);
      expect(addNext("second").id).toBe("second");
      expect(addNext("first").id).toBe("first");
      writeFileSync(dbFile(ws) + ".drop-after-commit", "");
      expect(() => addNext("third")).toThrow(/outcome of the statement in flight is unknown/);
      sql(ws, "UPDATE evidence_events SET chain_seq = 21 WHERE id = 'third'; UPDATE amc_chain_heads SET head_seq = 21");
      expect(() => addNext("third")).toThrow(/history|authentication/);
    } finally { reopened.close(); }
  }, TIMEOUT_MS);

  it("an identical ID with edited event bytes cannot be returned on a warm writer", () => {
    const ws = workspace(), sessionId = "edited-retry";
    const store = startedStore(ws, sessionId);
    const add = (id: string) => appendAudit(store, sessionId, id);
    try {
      add("one");
      add("two");
      sql(ws, "UPDATE evidence_events SET ts = ts + 1 WHERE chain_seq = 1");
      expect(() => add("one")).toThrow(/signed head|history|authenticated/);
    } finally { store.close(); }
  }, TIMEOUT_MS);

  it("a cold encrypted publication reports loss of the primary separately from damaged history", () => {
    const ws = pinnedWorkspace();
    writeFileSync(`${dbFile(ws)}.down`, "");
    expect(() => storeEncryptedBlob(ws, Buffer.from("new"))).toThrow(expect.objectContaining({ code: "POSTGRES_UNAVAILABLE" }));
  }, TIMEOUT_MS);

  it("an id used by another workspace's chain is refused, never returned as a retry", () => {
    const one = workspace();
    const two = workspace();
    writeFileSync(join(pgDir(two), "url"), `postgres://amc@db.example/amc?sslmode=verify-full&fakeSqlite=${encodeURIComponent(dbFile(one))}\n`, { mode: 0o600 });
    const first = startedStore(one, "s-same");
    const theirs = append(first, "s-same", 0, SESSION_GENESIS, "shared-id");
    first.close();
    const second = startedStore(two, "s-same");
    expect(() => append(second, "s-same", 0, SESSION_GENESIS, "shared-id")).toThrow(/already used by another chain/);
    expect(second.readAllEvents()).toEqual([]);
    second.close();
    const again = openPg(one, { readOnly: true });
    expect(again.readAllEvents().map((row) => row.event_hash)).toEqual([theirs.eventHash]);
    again.close();
  }, TIMEOUT_MS);

  it("only genesis is valid for the empty database tip and the signed position zero", () => {
    const ws = workspace(), chainId = ensurePostgresChainId(ws);
    const check = (hash: string, signed: string) => postgresChainProblems(ws, {
      chainId, events: [], head: { seq: 0, hash }
    }, { head: signPostgresHead(ws, chainId, signed, 0), error: null });
    expect(check(GLOBAL_GENESIS, GLOBAL_GENESIS)).toEqual([]);
    expect(check(sha256Hex("other"), GLOBAL_GENESIS)).toContainEqual(expect.stringMatching(/starting hash/));
    expect(check(GLOBAL_GENESIS, sha256Hex("other"))).toContainEqual(expect.stringMatching(/signed head/));
  }, TIMEOUT_MS);

  it("the read-only verifier refuses an unsigned position gap above a retained checkpoint", () => {
    const ws = pinnedWorkspace();
    const store = openPg(ws, { readOnly: true });
    const first = store.readAllEvents()[0]!;
    store.close();
    // This reader holds the checkpoint from the first row. A second writer added two valid rows.
    const checkpoint = signPostgresHead(ws, ensurePostgresChainId(ws), first.event_hash, 1);
    writeFileSync(join(ws, ".amc/postgres-store-head.json"), JSON.stringify(checkpoint));
    expect(verifyAlternateBackendEvidence(ws, null)).toEqual([]);
    sql(ws, "UPDATE evidence_events SET chain_seq = 5 WHERE chain_seq = 3; UPDATE amc_chain_heads SET head_seq = 5");
    expect(verifyLedgerIntegrity(ws).errors).toContainEqual(expect.stringMatching(/Postgres.*position/i));
    expect(() => openPg(ws)).toThrow(/authentication/);
  }, TIMEOUT_MS);

  it("a retry distinguishes an absent payload from a zero-byte blob", () => {
    const ws = workspace(), sessionId = "payload-retry";
    const store = startedStore(ws, sessionId);
    const add = (id: string, payload?: string | Buffer) => appendAudit(store, sessionId, id, payload);
    try {
      const omitted = add("omitted");
      expect(add("omitted")).toEqual(omitted);
      expect(() => add("omitted", "")).toThrow(/duplicate event id/);
      const empty = add("empty", "");
      expect(add("empty", Buffer.alloc(0))).toEqual(empty);
      expect(() => add("empty")).toThrow(/duplicate event id/);
      expect(store.readAllEvents()).toHaveLength(2);
    } finally { store.close(); }
  }, TIMEOUT_MS);

  it("a clean Postgres workspace verifies", () => {
    expect(verifyAlternateBackendEvidence(pinnedWorkspace(), null)).toEqual([]);
  }, TIMEOUT_MS);

  it("collects Postgres references before taking the local publication lock", () => {
    const lock = blobState.withBlobIndexLock;
    let inside = false;
    const queries: boolean[] = [];
    const original = SyncPgClient.prototype.query;
    const capture = vi.spyOn(SyncPgClient.prototype, "query").mockImplementation(function (this: SyncPgClient, ...args) {
      queries.push(inside);
      return original.apply(this, args);
    });
    const intercept = vi.spyOn(blobState, "withBlobIndexLock").mockImplementation((workspace, operation) => lock(workspace, () => {
      inside = true;
      try { return operation(); } finally { inside = false; }
    }));
    try {
      const ws = pinnedWorkspace();
      expect(intercept).toHaveBeenCalled();
      expect(queries.length).toBeGreaterThan(0);
      expect(queries).not.toContain(true);
      queries.length = 0;
      const path = join(ws, ".amc/blobs/index.jsonl");
      writeFileSync(path, readFileSync(path));
      storeEncryptedBlob(ws, Buffer.from("outside session"));
      expect(queries.length).toBeGreaterThan(0);
      expect(queries).not.toContain(true);
    } finally { intercept.mockRestore(); capture.mockRestore(); }
  }, TIMEOUT_MS);

  it("a different Postgres database cannot turn a retained history into an empty blob check", () => {
    const first = pinnedWorkspace();
    const second = pinnedWorkspace();
    const url = (ws: string) => join(pgDir(ws), "url");
    const index = join(first, ".amc/blobs/index.jsonl"), bytes = readFileSync(index);
    expect(process.env[POSTGRES_URL_FILE_ENV]).toBe(url(second));
    expect(verifyBlobStore(first)).toMatchObject({ ok: false, errors: [expect.stringMatching(/PostgreSQL/)] });
    // Simulate another process restoring the index before the first local writer opens it.
    writeFileSync(index, bytes);
    expect(() => storeEncryptedBlob(first, Buffer.from("must be refused"))).toThrow(/PostgreSQL/);
    expect(readFileSync(index)).toEqual(bytes);
    process.env[POSTGRES_URL_FILE_ENV] = url(first);
    expect(verifyBlobStore(first)).toMatchObject({ ok: true, checkedBlobRefs: 1 });
    storeEncryptedBlob(first, Buffer.from("restored"));
  }, TIMEOUT_MS);

  it("tail deletion that also rewinds amc_chain_heads is caught by the workspace's signed head", () => {
    const ws = pinnedWorkspace();
    sql(ws, `DELETE FROM evidence_events WHERE chain_seq = (SELECT max(chain_seq) FROM evidence_events);
      UPDATE amc_chain_heads SET head_seq = head_seq - 1,
        head_hash = (SELECT event_hash FROM evidence_events ORDER BY chain_seq DESC LIMIT 1)`);
    expect(verifyAlternateBackendEvidence(ws, null).join("\n")).toMatch(/signed head/);
  }, TIMEOUT_MS);

  it("tail deletion that leaves amc_chain_heads alone is caught by the database head", () => {
    const ws = pinnedWorkspace();
    sql(ws, "DELETE FROM evidence_events WHERE chain_seq = (SELECT max(chain_seq) FROM evidence_events)");
    expect(verifyAlternateBackendEvidence(ws, null).join("\n")).toMatch(/chain head/);
  }, TIMEOUT_MS);

  it("an emptied chain is an error when a head exists", () => {
    const ws = pinnedWorkspace();
    sql(ws, "DELETE FROM evidence_events; UPDATE amc_chain_heads SET head_seq = 0, head_hash = 'GENESIS'");
    expect(verifyAlternateBackendEvidence(ws, null).length).toBeGreaterThan(0);
  }, TIMEOUT_MS);

  it("a forged session seal is caught (session records are verified)", () => {
    const ws = pinnedWorkspace();
    sql(ws, "UPDATE sessions SET session_seal_sig = 'AAAA'");
    expect(verifyAlternateBackendEvidence(ws, null).join("\n")).toMatch(/seal/i);
  }, TIMEOUT_MS);

  it("a migrated chain truncated below the migration head is caught", () => {
    const ws = workspace();
    const sqlite = openSessionEventStore(ws, "sqlite");
    sqlite.startSession({ sessionId: "s-m", runtime: "amc", binaryPath: "pg-test", binarySha256: sha256Hex("m") });
    let prev = SESSION_GENESIS;
    for (const seq of [0, 1]) {
      prev = sqlite.appendSessionEvent({ sessionId: "s-m", runtime: "amc", eventType: seq === 0 ? "session/open" : "session/close",
        meta: embedEnvelope({}, { v: 1, sessionId: "s-m", seq, prevSessionEventHash: prev, turn: null, step: null, surface: { op: "none" }, synthetic: false }) }).eventHash;
    }
    sqlite.sealSession("s-m");
    sqlite.close();
    process.env[POSTGRES_URL_FILE_ENV] = join(pgDir(ws), "url");
    migrateSqliteToPostgres(ws);
    expect(verifyAlternateBackendEvidence(ws, null)).toEqual([]);
    // The determinism check left a scratch chain in the same database: scope the edit to this workspace's chain.
    const chain = `'${ensurePostgresChainId(ws)}'`;
    sql(ws, `DELETE FROM evidence_events WHERE chain_id = ${chain} AND chain_seq = (SELECT max(chain_seq) FROM evidence_events WHERE chain_id = ${chain});
      UPDATE amc_chain_heads SET head_seq = (SELECT max(chain_seq) FROM evidence_events WHERE chain_id = ${chain}),
        head_hash = (SELECT event_hash FROM evidence_events WHERE chain_id = ${chain} ORDER BY chain_seq DESC LIMIT 1) WHERE chain_id = ${chain}`);
    expect(verifyAlternateBackendEvidence(ws, null).join("\n")).toMatch(/signed head/);
  }, TIMEOUT_MS);

  it("run verification reads the session from Postgres, not from the operations ledger", async () => {
    const ws = pinnedWorkspace();
    const run = await verifyAgentRun(ws, "s-v");
    expect(run.sessionChainErrors).not.toContain("Session s-v not found");
    expect(run.ledgerErrors).toEqual([]);
  }, TIMEOUT_MS);

  it("budget and native-session readers include the Postgres rows", () => {
    const ws = pinnedWorkspace();
    const ids = readNativeSessionEvents(ws, "s-v").map((row) => row.id);
    expect(ids).toHaveLength(3);
    expect(readBudgetEvents(ws).map((row) => row.id)).toEqual(expect.arrayContaining(ids));
  }, TIMEOUT_MS);
});

/**
 * SyncPgClient blocks on Atomics.wait while its worker runs the driver. A wake
 * with no reply on the port (a late notify from the previous call, inferred
 * from one CI failure) must not be read as "no reply": it used to kill the
 * worker and throw PostgresUnavailableError long before the timeout. The
 * fixture driver spams Atomics.notify on the wake cell from inside the worker,
 * so every call sees stray wakes. It never writes the cell: only the worker's
 * reply path may, since the cell holding the caller's sequence number means
 * "your reply is here".
 */
describe("SyncPgClient wake handling", () => {
  const WAKE_PG = fileURLToPath(new URL("./fixtures/fake-pg-wake/index.cjs", import.meta.url));
  const WAKE_URL = "postgres://fake/amc?sslmode=verify-full";
  let client: SyncPgClient | null = null;
  afterEach(() => {
    client?.close();
    client = null;
  });

  function openWake(timeoutMs: number): SyncPgClient {
    client = new SyncPgClient(WAKE_URL, { driverModule: WAKE_PG, timeoutMs });
    return client;
  }

  it("answers a plain query through the fixture driver (control)", () => {
    expect(openWake(30_000).query("ECHO control").rows[0]?.tag).toBe("control");
  }, TIMEOUT_MS);

  it("stray wakes during slow queries do not fail them or mix up replies", () => {
    const pg = openWake(30_000);
    for (let i = 0; i < 5; i++) {
      const { rows } = pg.query(`SPAM q${i}`);
      // Each call gets its own reply, never an earlier or later one.
      expect(rows).toHaveLength(1);
      expect(rows[0]?.tag).toBe(`q${i}`);
      // Proves the caller really was woken without a reply while the query ran.
      expect(rows[0]?.woken).toBeGreaterThan(0);
      expect(rows[0]?.ticks).toBeGreaterThanOrEqual(6);
      expect(pg.query(`ECHO e${i}`).rows[0]?.tag).toBe(`e${i}`);
    }
  }, TIMEOUT_MS);

  it("a request that cannot be sent leaves the next call waiting, not spinning", () => {
    const pg = openWake(30_000);
    expect(pg.query("ECHO first").rows[0]?.tag).toBe("first");
    // A function cannot be cloned, so postMessage throws before the worker sees the request.
    expect(() => pg.query("ECHO lost", [() => 1])).toThrow(/could not be cloned/);
    const { rows } = pg.query("SPAM next");
    expect(rows[0]?.tag).toBe("next");
    // A caller spinning on "not-equal" is never a waiter, so no notify would wake it.
    expect(rows[0]?.woken).toBeGreaterThan(0);
  }, TIMEOUT_MS);

  it("the timeout still holds under stray wakes, and the next call gets a fresh worker", () => {
    const timeoutMs = 1_500;
    const pg = openWake(timeoutMs);
    const before = pg.query("ECHO before").rows[0]?.threadId;
    const started = performance.now();
    let caught: unknown = null;
    try {
      pg.query("HANG");
    } catch (error) {
      caught = error;
    }
    const elapsed = performance.now() - started;
    expect((caught as { code?: string } | null)?.code).toBe("POSTGRES_UNAVAILABLE");
    expect(String((caught as Error).message)).toMatch(/no reply within 1500 ms/);
    expect(elapsed).toBeGreaterThanOrEqual(timeoutMs - 5);
    expect(elapsed).toBeLessThan(10_000);
    const after = pg.query("ECHO after").rows;
    expect(after[0]?.tag).toBe("after");
    expect(typeof before).toBe("number");
    expect(after[0]?.threadId).not.toBe(before);
  }, TIMEOUT_MS);

  function currentWorker(pg: SyncPgClient): Worker {
    const worker = (pg as unknown as { worker: Worker | null }).worker;
    if (worker === null) throw new Error("the client has no worker");
    return worker;
  }

  /** Not events.once: it rejects on the worker's "error" event, which the client handles. */
  function exitOf(worker: Worker): Promise<number> {
    return new Promise((resolve) => worker.once("exit", resolve));
  }

  function caught(run: () => unknown): Error & { code?: string } {
    try {
      run();
    } catch (error) {
      return error as Error & { code?: string };
    }
    throw new Error("expected the call to throw");
  }

  it("a reply the worker cannot pass back fails at once as a statement error, and the worker keeps serving", () => {
    const pg = openWake(30_000);
    const before = pg.query("ECHO before").rows[0]?.threadId;
    const started = performance.now();
    const error = caught(() => pg.query("UNCLONEABLE"));
    expect(performance.now() - started).toBeLessThan(5_000);
    expect(error).toBeInstanceOf(PostgresStatementError);
    expect(error.message).toMatch(/could not be passed back/);
    expect(pg.query("ECHO after").rows[0]?.threadId).toBe(before);
  }, TIMEOUT_MS);

  it("a worker that dies between calls does not end the process; the next call fails once, then a fresh worker serves", async () => {
    const pg = openWake(30_000);
    const before = pg.query("ECHO before").rows[0]?.threadId;
    const exited = exitOf(currentWorker(pg));
    expect(pg.query("THROW_LATER").rows).toEqual([]);
    await exited;
    const error = caught(() => pg.query("ECHO lost"));
    expect(error.code).toBe("POSTGRES_UNAVAILABLE");
    expect(error.message).toMatch(/worker stopped \(driver boom\); any open transaction was aborted\. This statement was not sent/);
    const after = pg.query("ECHO after").rows[0]?.threadId;
    expect(typeof after).toBe("number");
    expect(after).not.toBe(before);
  }, TIMEOUT_MS);

  it("a worker that dies while the caller waits answers it at once with an unknown outcome, and fails only that call", async () => {
    const timeoutMs = 30_000;
    const pg = openWake(timeoutMs);
    const before = pg.query("ECHO before").rows[0]?.threadId;
    const exited = exitOf(currentWorker(pg));
    const started = performance.now();
    const error = caught(() => pg.query("CRASH"));
    expect(performance.now() - started).toBeLessThan(timeoutMs / 2);
    expect(error.code).toBe("POSTGRES_UNAVAILABLE");
    expect(error.message).toMatch(/driver boom.*outcome of the statement in flight is unknown/);
    await exited;
    const after = pg.query("ECHO after").rows[0]?.threadId;
    expect(typeof after).toBe("number");
    expect(after).not.toBe(before);
  }, TIMEOUT_MS);

  /** Cell 1 of the client's wake buffer: 0 while its worker lives, 1 once it is dying. */
  function wakeCells(pg: SyncPgClient): Int32Array {
    const shared = (pg as unknown as { shared: Int32Array | null }).shared;
    if (shared === null) throw new Error("the client has no wake buffer");
    return shared;
  }

  // Synchronous on purpose: like the store's transaction(), the caller never gives
  // the event loop a turn, so the worker's "error" event cannot reach the client.
  it.each(["THROW_LATER", "EXIT"])("a worker that dies between calls (%s) fails a caller that never yields at once, without sending, then a fresh worker serves", (op) => {
    const timeoutMs = 5_000;
    const pg = openWake(timeoutMs);
    const before = pg.query("ECHO before").rows[0]?.threadId;
    const cells = wakeCells(pg);
    expect(pg.query(op).rows).toEqual([]);
    // Block until the dying worker has raised its flag, the way synchronous work would.
    expect(Atomics.wait(cells, 1, 0, 30_000)).not.toBe("timed-out");
    const started = performance.now();
    const error = caught(() => pg.query("ECHO lost"));
    expect(performance.now() - started).toBeLessThan(timeoutMs / 2);
    expect(error.code).toBe("POSTGRES_UNAVAILABLE");
    expect(error.message).toMatch(/worker stopped.*This statement was not sent/);
    const after = pg.query("ECHO after").rows[0]?.threadId;
    expect(typeof after).toBe("number");
    expect(after).not.toBe(before);
  }, TIMEOUT_MS);

  it("a worker that exits while the caller waits fails that call at once with an unknown outcome, not after the timeout", () => {
    const timeoutMs = 5_000;
    const pg = openWake(timeoutMs);
    const before = pg.query("ECHO before").rows[0]?.threadId;
    const started = performance.now();
    const error = caught(() => pg.query("EXIT_MIDCALL"));
    expect(performance.now() - started).toBeLessThan(timeoutMs / 2);
    expect(error.code).toBe("POSTGRES_UNAVAILABLE");
    expect(error.message).toMatch(/worker stopped while the statement was in flight.*outcome of the statement in flight is unknown/);
    const after = pg.query("ECHO after").rows[0]?.threadId;
    expect(typeof after).toBe("number");
    expect(after).not.toBe(before);
  }, TIMEOUT_MS);
});
