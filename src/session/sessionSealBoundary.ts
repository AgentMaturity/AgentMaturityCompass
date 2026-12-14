import { mkdirSync, realpathSync } from "node:fs";
import { dirname, join } from "node:path";
import Database from "better-sqlite3";
import { AntiRollbackError, highWaterPath, readHighWater, recordHighWater, type HighWaterEntry } from "../keys/highWater.js";
import { legacyLedgerRowKeys } from "../keys/operationalLedgerReader.js";
import { withControlFileLock } from "../lifecycle/controlFileLock.js";
import { verifySessionSealSignature } from "../persistence/sessionRecordVerification.js";
import { verifyStoredSessionEventMetadata } from "../persistence/sessionStoreVerification.js";
import { withContainedJsonlReads } from "../persistence/jsonl/containedJsonl.js";
import { jsonlEventsPath, visitEventRows } from "../persistence/jsonl/jsonlEventLog.js";
import { decodeSessionSeal } from "../trust/sessionSealFormat.js";
import { workspaceSelfTrust } from "../trust/trustContext.js";
import type { EvidenceEvent, SessionRecord } from "../types.js";
import { containedExists, ensureContainedDir } from "../utils/containedFs.js";
import { pathExists } from "../utils/fs.js";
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
};
export type SessionSealBoundary = CheckedBoundary | { readonly status: "unchecked" };

function boundaryEpochKey(workspace: string, backend: Backend): string {
  return `session-seal-boundary-epoch:${backend}:${sha256Hex(realpathSync(workspace))}`;
}

/** Epoch 0 keeps the original key, so a cutover recorded before epochs existed still binds. */
function boundaryKey(workspace: string, backend: Backend): string {
  const epoch = readHighWater(boundaryEpochKey(workspace, backend))?.sequence ?? 0;
  return `session-seal-boundary:${backend}:${sha256Hex(realpathSync(workspace))}${epoch === 0 ? "" : `#${epoch}`}`;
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

function checkedBoundary(mark: HighWaterEntry, prefix: ReturnType<typeof prefixIdentity>): CheckedBoundary {
  const count = mark.sequence;
  const boundary = (cutoverPosition: number): CheckedBoundary => ({ status: "checked", cutoverEventCount: count, cutoverPosition });
  for (const version of ["v3", "v1"]) {
    if (mark.sha256 === sha256Hex(canonicalize({ domain: `amc.session-seal-boundary/${version}`, ...prefix }))) return boundary(count + 1);
  }
  // Existing v2 receipts keep their original inclusive position, without their old origin label.
  for (const placement of ["tail", "after-prefix"] as const) {
    for (const firstUse of [false, true]) {
      if (mark.sha256 === sha256Hex(canonicalize({ domain: "amc.session-seal-boundary/v2", ...prefix, placement, firstUse }))) {
        return boundary(placement === "tail" ? count : count + 1);
      }
    }
  }
  throw new AntiRollbackError("FORK_DETECTED", "The session history does not match this machine's seal format cutover.");
}

function checkBoundary(key: string, backend: Backend, history: AuthenticatedSessionSealHistory, mark: HighWaterEntry | null): SessionSealBoundary {
  if (!Number.isSafeInteger(history.eventCount) || history.eventCount < 0) throw new Error("Invalid authenticated event count.");
  if (mark === null) return { status: "unchecked" };
  if (history.eventCount < mark.sequence) {
    throw new AntiRollbackError("ROLLBACK_DETECTED", "The session history ends before this machine's seal format cutover.");
  }
  return checkedBoundary(mark, prefixIdentity(key, backend, history, mark.sequence));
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
  history: AuthenticatedSessionSealHistory, eventCount: number): boolean {
  try {
    const key = boundaryKey(workspace, backend);
    if (readHighWater(key) !== null) return true;
    if (!Number.isSafeInteger(history.eventCount) || !Number.isSafeInteger(eventCount) || eventCount < 0 || eventCount > history.eventCount) return false;
    const prefix = prefixIdentity(key, backend, history, eventCount);
    const digest = sha256Hex(canonicalize({ domain: "amc.session-seal-boundary/v3", ...prefix }));
    const state = dirname(highWaterPath());
    mkdirSync(dirname(state), { recursive: true, mode: 0o700 });
    ensureContainedDir(dirname(state), "state");
    return withControlFileLock({ root: state, name: "session-seal-cutover", timeoutMs: 100, operation: () =>
      readHighWater(key) !== null || recordHighWater(key, eventCount, digest) });
  } catch { return false; }
}

type WrittenSeal = Pick<SessionRecord, "session_id" | "session_seal_sig" | "ended_ts">;

type OriginRow = Pick<EvidenceEvent, "session_id" | "id" | "event_hash">;
const pendingOrigins = new Map<string, string>();

function originKey(workspace: string, backend: Backend, sessionId: string): string {
  return `session-seal-origin:${backend}:${sha256Hex(canonicalize([realpathSync(workspace), sessionId]))}`;
}

function originDigest(key: string, startedTs: number, row?: OriginRow): string {
  return row === undefined ? sha256Hex(canonicalize(["amc.session-seal-start/v1", key, startedTs]))
    : sha256Hex(canonicalize(["amc.session-seal-origin/v1", key, startedTs, row.id, row.event_hash]));
}

function sqliteOriginStart(db: Database.Database, row: OriginRow): number | undefined {
  const first = db.prepare(`SELECT e.id, e.event_hash, s.started_ts FROM evidence_events e JOIN sessions s ON s.session_id = e.session_id
    WHERE e.session_id = ? ORDER BY e.rowid LIMIT 1`).get(row.session_id) as (Pick<OriginRow, "id" | "event_hash"> & { started_ts: number }) | undefined;
  return first?.id === row.id && first.event_hash === row.event_hash ? first.started_ts : undefined;
}

/** Record local start and first-event provenance at separate durable stages. */
export class SessionSealOrigins {
  private markedHome: string | undefined;

  constructor(private readonly workspace: string, private readonly backend: Backend) {}

  started(sessionId: string, startedTs: number, writer?: Database.Database): void {
    try {
      const scope = this.openScope();
      if (!scope) return;
      const key = originKey(scope.workspace, this.backend, sessionId);
      this.save(scope, key, 0, originDigest(key, startedTs), writer?.inTransaction ? db =>
        db.prepare("SELECT started_ts FROM sessions WHERE session_id = ?").pluck().get(sessionId) === startedTs : undefined);
    } catch { reportCheckpointUnavailable(); }
  }

  appended(row: OriginRow, source: number | Database.Database | undefined): void {
    try {
      const scope = this.openScope();
      if (!scope || source === undefined) return;
      const startedTs = typeof source === "number" ? source : sqliteOriginStart(source, row);
      if (startedTs === undefined) return;
      const key = originKey(scope.workspace, this.backend, row.session_id);
      const start = originDigest(key, startedTs);
      const recorded = readHighWater(key);
      if (!(recorded?.sequence === 0 && recorded.sha256 === start) && pendingOrigins.get(`${key}\0${scope.home}\0${0}`) !== start) return;
      this.save(scope, key, 1, originDigest(key, startedTs, row), typeof source !== "number" && source.inTransaction ? db =>
        sqliteOriginStart(db, row) === startedTs : undefined);
    } catch { reportCheckpointUnavailable(); }
  }

  private openScope(): { workspace: string; home: string } | undefined {
    const home = highWaterPath();
    if (home === this.markedHome) return undefined;
    const workspace = realpathSync(this.workspace);
    if (readHighWater(boundaryKey(workspace, this.backend)) === null) return { workspace, home };
    this.markedHome = home;
    return undefined;
  }

  private save(scope: { workspace: string; home: string }, key: string, sequence: 0 | 1, digest: string,
    committed?: (db: Database.Database) => boolean): void {
    const persist = () => {
      if (highWaterPath() !== scope.home || readHighWater(boundaryKey(scope.workspace, this.backend)) !== null) return;
      if ((readHighWater(key)?.sequence ?? 0) > sequence) return;
      if (!recordHighWater(key, sequence, digest)) reportCheckpointUnavailable();
    };
    if (!committed) { persist(); return; }
    const pending = `${key}\0${scope.home}\0${sequence}`;
    pendingOrigins.set(pending, digest);
    queueMicrotask(() => {
      if (pendingOrigins.get(pending) !== digest) return;
      pendingOrigins.delete(pending);
      try {
        if (highWaterPath() === scope.home && committedSqlite(scope.workspace, committed)) persist();
      } catch { reportCheckpointUnavailable(); }
    });
  }
}

function locallyWrittenPrefix(workspace: string, backend: Backend, events: readonly EvidenceEvent[], record: SessionRecord): number | undefined {
  const firstIndex = events.findIndex(row => row.session_id === record.session_id);
  if (firstIndex < 0) return undefined;
  const key = originKey(workspace, backend, record.session_id);
  const expected = originDigest(key, record.started_ts, events[firstIndex]!);
  try {
    const origin = readHighWater(key);
    if (origin?.sha256 === expected || pendingOrigins.get(`${key}\0${highWaterPath()}\0${1}`) === expected) return firstIndex;
  } catch { reportCheckpointUnavailable(); }
  return undefined;
}

/** Use only the writer's physical snapshot, after its new seal is durable. */
export function publishSessionSealBoundary(workspace: string, backend: Backend, events: readonly EvidenceEvent[], lifecycle: Iterable<SessionRecord>,
  written: WrittenSeal, eventCountAtSeal = events.length): void {
  try {
    if (readHighWater(boundaryKey(workspace, backend)) !== null) return;
    if (!verifyStoredSessionEventMetadata(workspace, events, { trust: workspaceSelfTrust(workspace) }).ok) {
      reportCheckpointUnavailable();
      return;
    }
    const records = [...lifecycle];
    const record = records.find(value => value.session_id === written.session_id);
    const signature = record?.session_seal_sig;
    if (!record || !signature || signature !== written.session_seal_sig || record.ended_ts !== written.ended_ts
      || decodeSessionSeal(signature)?.version !== 2) return;
    let tail: EvidenceEvent | undefined;
    for (let i = events.length - 1; i >= 0; i--) {
      const event = events[i]!;
      if (event.session_id === written.session_id) { tail = event; break; }
    }
    const hash = tail?.event_hash ?? EMPTY_HASH;
    if (record.session_final_event_hash !== hash
      || !verifySessionSealSignature(record.session_id, hash, signature, legacyLedgerRowKeys(workspace), tail === undefined)) return;
    const prefix = locallyWrittenPrefix(workspace, backend, events, record) ?? eventCountAtSeal;
    const saved = recordSessionSealBoundary(workspace, backend, {
      eventCount: events.length, eventHashAt: position => events[position - 1]?.event_hash,
      ...(backend === "sqlite" ? { legacyEmptySealDigest: sqliteLegacyEmptySealDigest(records) } : {})
    }, prefix);
    if (!saved) reportCheckpointUnavailable();
  } catch { reportCheckpointUnavailable(); }
}

const SQLITE_PATH = ".amc/evidence.sqlite";

interface PendingSqliteCutover {
  writer: Database.Database;
  written: WrittenSeal;
  eventCount: number;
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

/** The store as it is now, read only to decide whether the recorded cutover still applies; it never admits a seal. */
function currentStoreHistory(workspace: string, backend: Backend, position: number): AuthenticatedSessionSealHistory {
  if (backend === "sqlite") {
    return committedSqlite(workspace, db => {
      const eventCount = db.prepare("SELECT count(*) FROM evidence_events").pluck().get() as number;
      const at = position >= 1 && position <= eventCount
        ? db.prepare("SELECT event_hash FROM evidence_events ORDER BY rowid LIMIT 1 OFFSET ?").pluck().get(position - 1) as string : undefined;
      const legacyEmptySealDigest = sqliteLegacyEmptySealDigest(db.prepare("SELECT * FROM sessions").all() as SessionRecord[]);
      return { eventCount, eventHashAt: (p: number) => p === position ? at : undefined, legacyEmptySealDigest };
    });
  }
  let eventCount = 0, at: string | undefined;
  if (pathExists(jsonlEventsPath(workspace))) {
    withContainedJsonlReads(() => visitEventRows(workspace, row => { eventCount += 1; if (eventCount === position) at = row.event_hash; }));
  }
  return { eventCount, eventHashAt: p => p === position ? at : undefined };
}

/**
 * Whether the store no longer holds this machine's cutover (it ends before it or differs there), so the cutover would
 * refuse every session start for good. Throws when that cannot be decided.
 */
export function sessionSealCutoverLost(workspace: string, backend: Backend): boolean {
  const key = boundaryKey(workspace, backend);
  const mark = readHighWater(key);
  if (mark === null) return false;
  try {
    checkBoundary(key, backend, currentStoreHistory(workspace, backend, mark.sequence), mark);
    return false;
  } catch (error) {
    if (error instanceof AntiRollbackError) return true;
    throw error;
  }
}

/**
 * A person's signed acceptance of an older evidence end (ledgerHeadAcceptance.ts) restarts the cutover only when the
 * accepted store no longer holds it, and records the new cutover at the accepted end in the same step. A store that
 * still holds the cutover keeps it. Returns false when the restart could not be decided or recorded.
 */
export function restartSessionSealBoundary(workspace: string, backend: Backend, acceptanceDigest: string, acceptedEnd: number): boolean {
  try {
    if (!sessionSealCutoverLost(workspace, backend)) return true;
    const epochKey = boundaryEpochKey(workspace, backend);
    if (!recordHighWater(epochKey, (readHighWater(epochKey)?.sequence ?? 0) + 1, acceptanceDigest)) return false;
    // The new cutover is the accepted end itself, never a later seal: a legacy seal (byte-identical to a row signature,
    // so anyone holding the ledger key can mint one) is admitted only on sessions that end at or before it.
    return recordSessionSealBoundary(workspace, backend, currentStoreHistory(workspace, backend, acceptedEnd), acceptedEnd);
  } catch { return false; }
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
      publishSessionSealBoundary(workspace, "sqlite", events, records, candidate.written, candidate.eventCount);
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
    const eventCount = writer.prepare("SELECT count(*) FROM evidence_events").pluck().get() as number;
    const pending = pendingSqlite.get(key);
    const candidate = { writer, written, eventCount };
    if (pending) { pending.push(candidate); return; }
    const batch = [candidate];
    pendingSqlite.set(key, batch);
    queueMicrotask(() => {
      // A standalone commit may have already published this batch and closed the workspace.
      if (pendingSqlite.get(key) !== batch) return;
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
