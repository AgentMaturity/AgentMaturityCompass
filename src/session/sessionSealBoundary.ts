import { randomUUID } from "node:crypto";
import { realpathSync } from "node:fs";
import { join } from "node:path";
import Database from "better-sqlite3";
import { AntiRollbackError, compareHighWater, highWaterPath, readHighWater, recordHighWater, type HighWaterEntry } from "../keys/highWater.js";
import { decodeSessionSeal, SESSION_SEAL_V2_PREFIX } from "../trust/sessionSealFormat.js";
import type { SessionRecord } from "../types.js";
import { containedExists } from "../utils/containedFs.js";
import { sha256Hex } from "../utils/hash.js";
import { canonicalize } from "../utils/json.js";

type Backend = "sqlite" | "jsonl";
const EMPTY_HASH = sha256Hex("EMPTY_SESSION");
const NO_LEGACY_EMPTY = sha256Hex("[]");

export interface AuthenticatedSessionSealHistory {
  readonly eventCount: number;
  /** One-based position in the authenticated physical store's global event chain. */
  eventHashAt(position: number): string | undefined;
  /** SQLite only. The complete set of legacy empty lifecycle records in this snapshot. */
  readonly legacyEmptySealDigest?: string;
}

type CheckedBoundary = { readonly status: "checked"; readonly cutoverEventCount: number };
export type SessionSealBoundary = CheckedBoundary | { readonly status: "unchecked" };

function boundaryKey(workspace: string, backend: Backend): string {
  return `session-seal-boundary:${backend}:${sha256Hex(realpathSync(workspace))}`;
}

/** A cutoff for a rowless legacy SQLite seal commits to its exact lifecycle record. */
export function sqliteLegacyEmptySealDigest(records: readonly SessionRecord[]): string {
  const empty = records.filter(record => record.ended_ts !== null && record.session_final_event_hash === EMPTY_HASH && typeof record.session_seal_sig === "string"
    && decodeSessionSeal(record.session_seal_sig)?.version === 1);
  empty.sort((a, b) => a.session_id < b.session_id ? -1 : a.session_id === b.session_id ? 0 : 1);
  return sha256Hex(canonicalize(empty.map(record => [record.session_id, record.started_ts, record.ended_ts,
    record.runtime, record.binary_path, record.binary_sha256, record.session_final_event_hash, record.session_seal_sig])));
}

function prefixDigest(key: string, backend: Backend, history: AuthenticatedSessionSealHistory, position: number): string {
  const head = position === 0 ? "GENESIS" : history.eventHashAt(position);
  if (head === undefined) throw new Error("Missing authenticated event at the session seal prefix position.");
  if (position !== 0 && !/^[a-f0-9]{64}$/.test(head)) throw new Error("The session seal prefix has a malformed event hash.");
  const legacyEmptySealDigest = backend === "sqlite" ? history.legacyEmptySealDigest ?? NO_LEGACY_EMPTY : null;
  if (legacyEmptySealDigest !== null && !/^[a-f0-9]{64}$/.test(legacyEmptySealDigest)) throw new Error("Malformed legacy empty seal digest.");
  return sha256Hex(canonicalize({ domain: "amc.session-seal-boundary/v1", key, position, head, legacyEmptySealDigest }));
}

function checkBoundary(key: string, backend: Backend, history: AuthenticatedSessionSealHistory, mark: HighWaterEntry | null): SessionSealBoundary {
  if (!Number.isSafeInteger(history.eventCount) || history.eventCount < 0) throw new Error("Invalid authenticated event count.");
  if (mark === null) return { status: "unchecked" };
  if (history.eventCount < mark.sequence) {
    throw new AntiRollbackError("ROLLBACK_DETECTED", "The session history ends before this machine's seal format cutover.");
  }
  compareHighWater(key, mark, mark.sequence, prefixDigest(key, backend, history, mark.sequence));
  return { status: "checked", cutoverEventCount: mark.sequence };
}

/** Capture the expected position before a streamed pass; its caller authenticates the complete snapshot. */
export function openSessionSealBoundary(workspace: string, backend: Backend) {
  if (backend === "sqlite") completeSqliteSessionSealBoundary(workspace);
  const key = boundaryKey(workspace, backend);
  const mark = readHighWater(key);
  return { cutoverEventCount: mark?.sequence ?? null, verify: (history: AuthenticatedSessionSealHistory) => checkBoundary(key, backend, history, mark) };
}

/** Inspect the known floor, including a committed seal whose local publication is still queued. */
export function readSessionSealBoundary(workspace: string, backend: Backend,
  history: AuthenticatedSessionSealHistory): SessionSealBoundary {
  return openSessionSealBoundary(workspace, backend).verify(history);
}

/** Call under the physical store's writer lock before committing its first v2 seal. The floor never advances. */
export function recordSessionSealBoundary(workspace: string, backend: Backend,
  history: AuthenticatedSessionSealHistory, hasV2Seals: boolean): CheckedBoundary {
  const key = boundaryKey(workspace, backend);
  const existing = checkBoundary(key, backend, history, readHighWater(key));
  if (existing.status === "checked") return existing;
  if (hasV2Seals) throw new Error("The session seal cutover is unknown on this machine. Restore its original checkpoint.");
  const count = history.eventCount;
  if (!recordHighWater(key, count, prefixDigest(key, backend, history, count))) {
    throw new Error("The session seal cutover checkpoint could not be saved.");
  }
  return { status: "checked", cutoverEventCount: count };
}

const SQLITE_RECEIPT = "amc.session-seal-cutover.v2";
const SQLITE_PATH = ".amc/evidence.sqlite";

interface PendingSqliteCutover {
  workspace: string;
  writer: Database.Database;
  token: string;
  sessionId: string;
  sealSig: string;
  prefix: { count: number; head: string; legacyEmptySealDigest: string };
}
const pendingSqlite = new Map<string, PendingSqliteCutover>();

function pendingKey(workspace: string): string {
  return `${boundaryKey(workspace, "sqlite")}\0${highWaterPath()}`;
}

function committedSqlite<T>(workspace: string, inspect: (db: Database.Database) => T): T {
  if (!containedExists(workspace, SQLITE_PATH)) throw new Error("The committed ledger for the seal cutover is missing.");
  for (const suffix of ["-wal", "-shm", "-journal"]) containedExists(workspace, SQLITE_PATH + suffix);
  const db = new Database(join(workspace, SQLITE_PATH), { readonly: true, fileMustExist: true, timeout: 100 });
  try { return db.transaction(() => inspect(db))(); }
  finally { db.close(); }
}

function sqliteObservation(db: Database.Database): AuthenticatedSessionSealHistory {
  const count = db.prepare("SELECT count(*) FROM evidence_events").pluck().get() as number;
  const legacyEmptySealDigest = sqliteLegacyEmptySealDigest(db.prepare("SELECT * FROM sessions WHERE session_final_event_hash = ?").all(EMPTY_HASH) as SessionRecord[]);
  return { eventCount: count, legacyEmptySealDigest, eventHashAt: position => db.prepare("SELECT event_hash FROM evidence_events ORDER BY rowid LIMIT 1 OFFSET ?")
    .pluck().get(position - 1) as string | undefined };
}

function sqliteReceipt(db: Database.Database): unknown {
  return db.prepare("SELECT value FROM schema_meta WHERE key = ?").pluck().get(SQLITE_RECEIPT);
}

function publishCommittedSqliteCutover(key: string, pending: PendingSqliteCutover): boolean {
  return committedSqlite(pending.workspace, db => {
    if (sqliteReceipt(db) !== pending.token) return false;
    const seal = db.prepare("SELECT session_seal_sig FROM sessions WHERE session_id = ?").pluck().get(pending.sessionId);
    if (seal !== pending.sealSig) throw new Error("The committed session seal cutover receipt does not match its seal.");
    const current = sqliteObservation(db);
    const { count, head, legacyEmptySealDigest } = pending.prefix;
    if (current.eventCount < count || (count !== 0 && current.eventHashAt(count) !== head)
      || current.legacyEmptySealDigest !== legacyEmptySealDigest) {
      throw new Error("The committed ledger prefix changed before the session seal cutover was recorded.");
    }
    recordSessionSealBoundary(pending.workspace, "sqlite", { ...current, eventCount: count }, false);
    pendingSqlite.delete(key);
    return true;
  });
}

/** Flush a seal already committed by a synchronous caller, including before its queued callback runs. */
export function completeSqliteSessionSealBoundary(workspace: string): void {
  if (pendingSqlite.size === 0) return;
  const key = pendingKey(workspace);
  const pending = pendingSqlite.get(key);
  if (!pending) return;
  try {
    if (!publishCommittedSqliteCutover(key, pending) && (!pending.writer.open || !pending.writer.inTransaction)) pendingSqlite.delete(key);
  } catch (error) {
    pendingSqlite.delete(key);
    throw error;
  }
}

/** Register the cutover only within the same transaction as its first successful v2 seal update. */
export function stageSqliteSessionSealBoundary(workspace: string, writer: Database.Database, sessionId: string, sealSig: string): void {
  if (!writer.inTransaction) throw new Error("The SQLite seal cutover needs the seal transaction.");
  workspace = realpathSync(workspace);
  const key = pendingKey(workspace);
  const reader = openSessionSealBoundary(workspace, "sqlite");
  if (reader.cutoverEventCount !== null) { reader.verify(sqliteObservation(writer)); return; }
  const previous = pendingSqlite.get(key);
  if (previous?.writer === writer && sqliteReceipt(writer) === previous.token) return;
  const prefix = committedSqlite(workspace, db => {
    if (sqliteReceipt(db) !== undefined || db.prepare("SELECT 1 FROM sessions WHERE substr(session_seal_sig, 1, ?) = ? LIMIT 1")
      .get(SESSION_SEAL_V2_PREFIX.length, SESSION_SEAL_V2_PREFIX) !== undefined) {
      throw new Error("The session seal cutover is unknown on this machine. Restore its original checkpoint.");
    }
    const history = sqliteObservation(db);
    const head = history.eventCount === 0 ? "GENESIS" : history.eventHashAt(history.eventCount);
    if (head === undefined) throw new Error("The committed session seal cutover prefix has no head.");
    return { count: history.eventCount, head, legacyEmptySealDigest: history.legacyEmptySealDigest! };
  });
  const token = randomUUID();
  writer.prepare("INSERT INTO schema_meta (key, value) VALUES (?, ?)").run(SQLITE_RECEIPT, token);
  pendingSqlite.set(key, { workspace, writer, token, sessionId, sealSig, prefix });
  queueMicrotask(() => {
    if (!pendingSqlite.has(key)) return;
    try {
      if (pendingKey(workspace) === key) completeSqliteSessionSealBoundary(workspace);
      else pendingSqlite.delete(key);
    } catch {
      pendingSqlite.delete(key);
      process.emitWarning("The committed session seal cutover checkpoint could not be saved.", "AmcSessionSealWarning");
    }
  });
}

/** A legacy nonempty seal needs the position of its first authenticated event. */
export function legacySessionSealAdmission(boundary: SessionSealBoundary, firstEventPosition: number): "admitted" | "unchecked" | "refused" {
  if (!Number.isSafeInteger(firstEventPosition) || firstEventPosition < 1) throw new Error("A legacy seal needs a positive event position.");
  if (boundary.status === "unchecked") return "unchecked";
  return firstEventPosition <= boundary.cutoverEventCount ? "admitted" : "refused";
}
