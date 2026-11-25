import { mkdirSync, realpathSync } from "node:fs";
import { dirname, join } from "node:path";
import Database from "better-sqlite3";
import { AntiRollbackError, highWaterPath, readHighWater, recordHighWater, type HighWaterEntry } from "../keys/highWater.js";
import { legacyLedgerRowKeys } from "../keys/operationalLedgerReader.js";
import { withControlFileLock } from "../lifecycle/controlFileLock.js";
import { verifySessionSealSignature } from "../persistence/sessionRecordVerification.js";
import { verifyStoredSessionEventMetadata } from "../persistence/sessionStoreVerification.js";
import { decodeSessionSeal, SESSION_SEAL_V2_PREFIX } from "../trust/sessionSealFormat.js";
import { workspaceSelfTrust } from "../trust/trustContext.js";
import type { EvidenceEvent, SessionRecord } from "../types.js";
import { containedExists, ensureContainedDir } from "../utils/containedFs.js";
import { sha256Hex } from "../utils/hash.js";
import { canonicalize } from "../utils/json.js";

type Backend = "sqlite" | "jsonl";
const EMPTY_HASH = sha256Hex("EMPTY_SESSION");
const NO_LEGACY_EMPTY = sha256Hex("[]");
const MAX_CHECKPOINT_BYTES = 256 * 1024 * 1024;
let warnedUnavailable = false;

function reportCheckpointUnavailable(): void {
  if (warnedUnavailable) return;
  warnedUnavailable = true;
  process.emitWarning("The session seal checkpoint could not be recorded. Verification will report its status.", "AmcSessionSealWarning");
}

export interface AuthenticatedSessionSealHistory {
  readonly eventCount: number;
  /** One-based position in the authenticated physical store's global event chain. */
  eventHashAt(position: number): string | undefined;
  /** SQLite only. The complete set of legacy empty lifecycle records in this snapshot. */
  readonly legacyEmptySealDigest?: string;
}

type CheckedBoundary = {
  readonly status: "checked";
  readonly cutoverEventCount: number;
  readonly cutoverPosition: number;
  readonly sealCutover?: "first-use";
};
export type SessionSealBoundary = CheckedBoundary | { readonly status: "unchecked" };

interface Cutover {
  readonly eventCount: number;
  readonly placement: "tail" | "after-prefix";
  readonly firstUse?: true;
}

const cutoverKinds = [
  { placement: "tail" }, { placement: "after-prefix" },
  { placement: "tail", firstUse: true }, { placement: "after-prefix", firstUse: true }
] satisfies readonly Omit<Cutover, "eventCount">[];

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

function prefixIdentity(key: string, backend: Backend, history: AuthenticatedSessionSealHistory, position: number) {
  const head = position === 0 ? "GENESIS" : history.eventHashAt(position);
  if (head === undefined) throw new Error("Missing authenticated event at the session seal prefix position.");
  if (position !== 0 && !/^[a-f0-9]{64}$/.test(head)) throw new Error("The session seal prefix has a malformed event hash.");
  const legacyEmptySealDigest = backend === "sqlite" ? history.legacyEmptySealDigest ?? NO_LEGACY_EMPTY : null;
  if (legacyEmptySealDigest !== null && !/^[a-f0-9]{64}$/.test(legacyEmptySealDigest)) throw new Error("Malformed legacy empty seal digest.");
  return { key, position, head, legacyEmptySealDigest };
}

function cutoverDigest(prefix: ReturnType<typeof prefixIdentity>, cutover: Omit<Cutover, "eventCount">): string {
  return sha256Hex(canonicalize({ domain: "amc.session-seal-boundary/v2", ...prefix,
    placement: cutover.placement, firstUse: cutover.firstUse === true }));
}

function checkedBoundary(eventCount: number, kind: Omit<Cutover, "eventCount">): CheckedBoundary {
  return { status: "checked", cutoverEventCount: eventCount, cutoverPosition: eventCount + (kind.placement === "tail" ? 0 : 1),
    ...(kind.firstUse ? { sealCutover: "first-use" } : {}) };
}

function checkBoundary(key: string, backend: Backend, history: AuthenticatedSessionSealHistory, mark: HighWaterEntry | null): SessionSealBoundary {
  if (!Number.isSafeInteger(history.eventCount) || history.eventCount < 0) throw new Error("Invalid authenticated event count.");
  if (mark === null) return { status: "unchecked" };
  if (history.eventCount < mark.sequence) {
    throw new AntiRollbackError("ROLLBACK_DETECTED", "The session history ends before this machine's seal format cutover.");
  }
  const prefix = prefixIdentity(key, backend, history, mark.sequence);
  // Preserve the previous mark's prefix and treat the next row as its first position requiring a v2 seal.
  if (mark.sha256 === sha256Hex(canonicalize({ domain: "amc.session-seal-boundary/v1", ...prefix }))) {
    return checkedBoundary(mark.sequence, { placement: "after-prefix" });
  }
  for (const kind of cutoverKinds) {
    if (mark.sha256 === cutoverDigest(prefix, kind)) return checkedBoundary(mark.sequence, kind);
  }
  throw new AntiRollbackError("FORK_DETECTED", "The session history does not match this machine's seal format cutover.");
}

/** Capture the expected position before a streamed pass; its caller authenticates the complete snapshot. */
export function openSessionSealBoundary(workspace: string, backend: Backend) {
  try {
    const key = boundaryKey(workspace, backend);
    const mark = readHighWater(key);
    return { cutoverEventCount: mark?.sequence ?? null, verify: (history: AuthenticatedSessionSealHistory) => checkBoundary(key, backend, history, mark) };
  } catch (error) {
    return { cutoverEventCount: null, verify: (_history: AuthenticatedSessionSealHistory): SessionSealBoundary => { throw error; } };
  }
}

/** Inspect the known floor without changing local state. */
export function readSessionSealBoundary(workspace: string, backend: Backend,
  history: AuthenticatedSessionSealHistory): SessionSealBoundary {
  return openSessionSealBoundary(workspace, backend).verify(history);
}

/** Save an authenticated first floor. An unavailable checkpoint never affects a committed seal. */
export function recordSessionSealBoundary(workspace: string, backend: Backend,
  history: AuthenticatedSessionSealHistory, cutover: Cutover): boolean {
  try {
    const key = boundaryKey(workspace, backend);
    if (readHighWater(key) !== null) return true;
    const { eventCount, placement } = cutover;
    if (!Number.isSafeInteger(eventCount) || eventCount < (placement === "tail" ? 1 : 0) || eventCount > history.eventCount) return false;
    const digest = cutoverDigest(prefixIdentity(key, backend, history, eventCount), cutover);
    const state = dirname(highWaterPath());
    mkdirSync(dirname(state), { recursive: true, mode: 0o700 });
    ensureContainedDir(dirname(state), "state");
    return withControlFileLock({ root: state, name: "session-seal-cutover", timeoutMs: 100, operation: () =>
      readHighWater(key) !== null || recordHighWater(key, eventCount, digest) });
  } catch { return false; }
}

type WrittenSeal = Pick<SessionRecord, "session_id" | "session_seal_sig" | "ended_ts">;

/** Use only the writer's physical snapshot, after its new seal is durable. */
export function publishSessionSealBoundary(workspace: string, backend: Backend, events: readonly EvidenceEvent[], lifecycle: Iterable<SessionRecord>,
  written: WrittenSeal, priorV2?: ReadonlySet<string>, eventCountAtSeal = events.length): void {
  try {
    if (readHighWater(boundaryKey(workspace, backend)) !== null) return;
    if (!verifyStoredSessionEventMetadata(workspace, events, { trust: workspaceSelfTrust(workspace) }).ok) {
      reportCheckpointUnavailable();
      return;
    }
    const tails = new Map<string, number>();
    for (const [index, event] of events.entries()) tails.set(event.session_id, index + 1);
    const records = [...lifecycle];
    const keys = legacyLedgerRowKeys(workspace);
    let earliestTail: number | undefined;
    let sawCurrent = false;
    let firstUse: true | undefined;
    for (const record of records) {
      const current = record.session_id === written.session_id;
      if (current && (record.session_seal_sig !== written.session_seal_sig || record.ended_ts !== written.ended_ts)) continue;
      if (!current && priorV2 && !priorV2.has(record.session_id)) continue;
      const signature = record.session_seal_sig;
      if (!signature || decodeSessionSeal(signature)?.version !== 2 || record.ended_ts === null) continue;
      const position = tails.get(record.session_id);
      const hash = position === undefined ? EMPTY_HASH : events[position - 1]!.event_hash;
      if (record.session_final_event_hash !== hash || !verifySessionSealSignature(record.session_id, hash, signature, keys, position === undefined)) continue;
      if (current) sawCurrent = true;
      else firstUse = true;
      if (position !== undefined && (earliestTail === undefined || position < earliestTail)) earliestTail = position;
    }
    if (!sawCurrent) return;
    const saved = recordSessionSealBoundary(workspace, backend, {
      eventCount: events.length, eventHashAt: position => events[position - 1]?.event_hash,
      ...(backend === "sqlite" ? { legacyEmptySealDigest: sqliteLegacyEmptySealDigest(records) } : {})
    }, { eventCount: earliestTail ?? eventCountAtSeal, placement: earliestTail === undefined ? "after-prefix" : "tail", firstUse });
    if (!saved) reportCheckpointUnavailable();
  } catch { reportCheckpointUnavailable(); }
}

const SQLITE_PATH = ".amc/evidence.sqlite";

interface PendingSqliteCutover {
  writer: Database.Database;
  written: WrittenSeal;
  eventCount: number;
  priorV2: ReadonlySet<string>;
}
const pendingSqlite = new Map<string, PendingSqliteCutover[]>();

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

/** Flush after a standalone commit or when a nested writer's synchronous caller has returned. */
export function completeSqliteSessionSealBoundary(workspace: string): void {
  if (pendingSqlite.size === 0) return;
  try {
    const key = pendingKey(workspace);
    const pending = pendingSqlite.get(key);
    if (!pending || pending.some(({ writer }) => writer.open && writer.inTransaction)) return;
    pendingSqlite.delete(key);
    committedSqlite(workspace, db => {
      const bytes = Number(db.pragma("page_count", { simple: true })) * Number(db.pragma("page_size", { simple: true }));
      if (!Number.isSafeInteger(bytes) || bytes > MAX_CHECKPOINT_BYTES) { reportCheckpointUnavailable(); return; }
      const records = db.prepare("SELECT * FROM sessions").all() as SessionRecord[];
      const byId = new Map(records.map(record => [record.session_id, record]));
      const candidate = pending.find(({ written }) => {
        const stored = byId.get(written.session_id);
        return stored?.session_seal_sig === written.session_seal_sig && stored.ended_ts === written.ended_ts;
      });
      if (!candidate) return;
      const events = db.prepare("SELECT * FROM evidence_events ORDER BY rowid").all() as EvidenceEvent[];
      publishSessionSealBoundary(workspace, "sqlite", events, records, candidate.written, candidate.priorV2, candidate.eventCount);
    });
  } catch { reportCheckpointUnavailable(); }
}

/** Remember the candidate inside the seal transaction. Readers never publish it. */
export function stageSqliteSessionSealBoundary(workspace: string, writer: Database.Database, sessionId: string, sealSig: string, endedTs: number): void {
  try {
    const written = { session_id: sessionId, session_seal_sig: sealSig, ended_ts: endedTs };
    workspace = realpathSync(workspace);
    if (readHighWater(boundaryKey(workspace, "sqlite")) !== null) return;
    const key = pendingKey(workspace);
    const priorV2 = new Set(writer.prepare("SELECT session_id FROM sessions WHERE session_id <> ? AND substr(session_seal_sig, 1, ?) = ?")
      .pluck().all(written.session_id, SESSION_SEAL_V2_PREFIX.length, SESSION_SEAL_V2_PREFIX) as string[]);
    const eventCount = writer.prepare("SELECT count(*) FROM evidence_events").pluck().get() as number;
    const pending = pendingSqlite.get(key);
    const candidate = { writer, written, eventCount, priorV2 };
    if (pending) { pending.push(candidate); return; }
    pendingSqlite.set(key, [candidate]);
    queueMicrotask(() => {
      try {
        if (pendingKey(workspace) === key) completeSqliteSessionSealBoundary(workspace);
        else pendingSqlite.delete(key);
      } catch { pendingSqlite.delete(key); reportCheckpointUnavailable(); }
    });
  } catch { reportCheckpointUnavailable(); }
}

/** A legacy nonempty seal must end before the inclusive cutover position. */
export function legacySessionSealAdmission(boundary: SessionSealBoundary, lastEventPosition: number): "admitted" | "unchecked" | "refused" {
  if (!Number.isSafeInteger(lastEventPosition) || lastEventPosition < 1) throw new Error("A legacy seal needs a positive event position.");
  if (boundary.status === "unchecked") return "unchecked";
  return lastEventPosition < boundary.cutoverPosition ? "admitted" : "refused";
}
