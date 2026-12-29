import Database from "better-sqlite3";
import { openEvidenceReader } from "../ledger/ledgerConnection.js";
import { lstatSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { readContainedOrNull } from "../utils/containedFs.js";
import type { EvidenceEvent } from "../types.js";
import { findSessionLifecycleOrphans } from "../persistence/sessionRecordVerification.js";
import { beginStoredSessionMetadataVerification } from "../persistence/sessionStoreVerification.js";
import { loadBoundedSubjectSearchHistory, sessionHistoryMonitorPin, SessionHistoryLimit, SessionHistoryRefused,
  withSessionHistorySnapshot, WorkspaceHistoryOrphanRefused, WORKSPACE_ORPHAN_REMEDIATION, type SessionHistorySnapshot } from "./sessionEventHistory.js";
import { readSessionQuarantineJournal } from "./sessionQuarantineJournal.js";
import { checkSubjectVaultPath } from "./subjectSearchContent.js";

const MAX_EVENTS = 2048;
const MAX_SESSIONS = 1000;
const MAX_SQLITE_BYTES = 32 * 1024 * 1024;
const MAX_JSONL_BYTES = 8 * 1024 * 1024;
const SUBJECT_SEARCH_MILLISECONDS = 3000;
export const MAX_SUBJECT_SEARCH_MILLISECONDS = 120_000;

const STREAM_EVENTS = 65_536;
const STREAM_SESSIONS = 8_192;
const STREAM_ROW_BYTES = 1024 * 1024;
const STREAM_FILE_BYTES = 256 * 1024 * 1024;

export type SubjectHistoryRefusal = "history-limit" | "history-unverified" | "time-limit";
const DOWNGRADE_REASON = "has a legacy seal after the session seal format cutover.";

export class SubjectHistoryRefused extends Error {
  constructor(readonly code: SubjectHistoryRefusal, readonly detail?: string) {
    super(detail ?? "Signed session history could not be searched within its safety limits.");
  }
}

function recoveryDetail(error: unknown): string | undefined {
  if (error instanceof WorkspaceHistoryOrphanRefused) {
    return `${error.code}: A session cannot verify because ${error.reason}. ${WORKSPACE_ORPHAN_REMEDIATION}`;
  }
  if (error instanceof SessionHistoryRefused && error.code === "TAMPERED" && error.message.endsWith(DOWNGRADE_REASON)) {
    return `TAMPERED: A session ${DOWNGRADE_REASON}`;
  }
  return undefined;
}

export interface SubjectHistoryProgress {
  rowsChecked: number;
  sessionsChecked: number;
  peakEventRows: number | null;
}

export function subjectSearchDeadline(milliseconds: number = SUBJECT_SEARCH_MILLISECONDS): number {
  if (!Number.isSafeInteger(milliseconds) || milliseconds < 1 || milliseconds > MAX_SUBJECT_SEARCH_MILLISECONDS) {
    throw new Error("Choose a search time limit from 1 to 120,000 milliseconds.");
  }
  return performance.now() + milliseconds;
}

function checkDeadline(deadline: number): void {
  if (performance.now() >= deadline) throw new SubjectHistoryRefused("time-limit");
}

function verifySnapshot(snapshot: SessionHistorySnapshot, expectedMonitorFingerprint: string | undefined,
  progress: SubjectHistoryProgress, visit?: (workspace: string, row: EvidenceEvent) => void) {
  checkSubjectVaultPath(snapshot.workspace);
  // An exact membership index in a private SQLite temporary database keeps IDs out of the JavaScript heap.
  const index = new Database("");
  try {
    index.exec("PRAGMA cache_size = -1024; PRAGMA journal_mode = OFF; CREATE TABLE seen (id BLOB PRIMARY KEY) WITHOUT ROWID; BEGIN");
    const insert = index.prepare("INSERT OR IGNORE INTO seen (id) VALUES (?)");
    const verifier = beginStoredSessionMetadataVerification(snapshot.workspace,
      { requireSessionRecords: true, expectedMonitorFingerprint, sealBackend: snapshot.backend },
      id => insert.run(Buffer.from(id, "utf16le")).changes === 0);
    const refuse = () => { throw new SubjectHistoryRefused("history-unverified"); };
    const measured = snapshot.visitEvents(row => {
      if (progress.rowsChecked >= STREAM_EVENTS || row.id.length > 1024) throw new SubjectHistoryRefused("history-limit");
      progress.rowsChecked++;
      if (!verifier.visitEvent(row)) refuse();
      visit?.(snapshot.workspace, row);
    });
    progress.peakEventRows = measured.peakEventRows;
    const sessionIds = verifier.sessionIds(), now = Date.now();
    snapshot.visitSessionRecords(record => {
      progress.sessionsChecked++;
      // A record-only start may hide deleted rows; the bounded reader names it or isolates its quarantine.
      if (!sessionIds.has(record.session_id) && findSessionLifecycleOrphans([], [record], now).length) refuse();
      if (!verifier.visitSessionRecord(record)) refuse();
    });
    if (progress.rowsChecked === 0) refuse();
    const verdict = verifier.finish();
    const { monitorFingerprint, anchored } = verdict.trustRoot;
    if (verdict.errors.some(error => error.endsWith(DOWNGRADE_REASON))) {
      throw new SubjectHistoryRefused("history-unverified", `TAMPERED: A session ${DOWNGRADE_REASON}`);
    }
    if (!verdict.ok || monitorFingerprint === null) throw new SubjectHistoryRefused("history-unverified");
    return { monitorFingerprint, anchored };
  } finally { index.close(); }
}

function visitFencedSubjectSnapshot(snapshot: SessionHistorySnapshot, pin: string | undefined, progress: SubjectHistoryProgress,
  visit: (workspace: string, row: EvidenceEvent) => void) {
  const currentJournal = () => readSessionQuarantineJournal(snapshot.workspace, snapshot.backend);
  const journal = currentJournal();
  const mayIsolate = [...journal.latest.values()].some(entry => entry.action === "quarantine");
  let verified;
  try { verified = verifySnapshot(snapshot, pin, progress, mayIsolate ? undefined : visit); }
  catch (error) {
    if (mayIsolate && canDiagnoseOrphan(error)) return null;
    throw error;
  }
  // A clean store with old dispositions can still use the full streaming limits.
  if (mayIsolate) snapshot.visitEvents(row => visit(snapshot.workspace, row));
  const final = currentJournal();
  if (final.head !== journal.head || final.sequence !== journal.sequence || final.warnings.join() !== journal.warnings.join()) {
    throw new SubjectHistoryRefused("history-unverified", "Quarantine changed during the search. Try the search again.");
  }
  return verified;
}

function canDiagnoseOrphan(error: unknown): boolean {
  return error instanceof SubjectHistoryRefused ? error.code === "history-unverified" && error.detail === undefined
    : error instanceof SessionHistoryRefused && !(error instanceof SessionHistoryLimit) && ["TAMPERED", "UNSEALED"].includes(error.code);
}

/** Authenticate one fenced store. A caller may buffer matches in its callback and publish them only after return. */
export function visitSubjectEvidence(workspace: string, deadline: number, expectedMonitorFingerprint: string | undefined,
  progress: SubjectHistoryProgress, visit: (workspace: string, row: EvidenceEvent) => void): SubjectSnapshotCoverage {
  const check = () => checkDeadline(deadline);
  try {
    check();
    const pin = sessionHistoryMonitorPin(expectedMonitorFingerprint);
    const trustRoot = withSessionHistorySnapshot(workspace, {
      maxRowBytes: STREAM_ROW_BYTES, maxSessions: STREAM_SESSIONS, maxFileBytes: STREAM_FILE_BYTES, check
    }, snapshot => visitFencedSubjectSnapshot(snapshot, pin, progress, visit));
    check();
    if (trustRoot !== null) return trustRoot;
  } catch (error) {
    if (canDiagnoseOrphan(error)) {
      try { readBoundedSubjectSnapshot(workspace, deadline, expectedMonitorFingerprint); }
      catch (diagnosis) {
        if (diagnosis instanceof SubjectHistoryRefused && diagnosis.detail !== undefined) throw diagnosis;
      }
    }
    if (error instanceof SubjectHistoryRefused) throw error;
    if (error instanceof SessionHistoryLimit) throw new SubjectHistoryRefused("history-limit");
    throw new SubjectHistoryRefused("history-unverified");
  }
  // Only the bounded workspace verifier can match the complete orphan snapshot to its signed disposition.
  const history = readBoundedSubjectSnapshot(workspace, deadline, expectedMonitorFingerprint);
  progress.rowsChecked = history.rowsChecked;
  progress.sessionsChecked = history.sessionsChecked;
  progress.peakEventRows = history.rowsChecked;
  for (const row of history.rows) { check(); visit(history.workspace, row); }
  const { monitorFingerprint, anchored, quarantinedSessions } = history;
  return { monitorFingerprint, anchored, quarantinedSessions };
}

interface SubjectSnapshotCoverage {
  readonly monitorFingerprint: string;
  readonly anchored: boolean;
  readonly quarantinedSessions?: readonly string[];
}

interface BoundedSubjectEvidence extends SubjectSnapshotCoverage {
  readonly workspace: string;
  readonly rows: readonly EvidenceEvent[];
  readonly storeHeadEventHash: string;
  readonly sealedSessionIds: ReadonlySet<string>;
}

function fileStamp(path: string, limit: number): string | null {
  try {
    const stat = lstatSync(path);
    if (!stat.isFile() || stat.nlink > 1) throw new SubjectHistoryRefused("history-unverified");
    if (stat.size > limit) throw new SubjectHistoryRefused("history-limit");
    return `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}`;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

function sqliteLimits(workspace: string): void {
  const path = join(workspace, ".amc", "evidence.sqlite");
  const before = ["", "-wal", "-journal"].map(ext => fileStamp(path + ext, MAX_SQLITE_BYTES));
  fileStamp(path + "-shm", MAX_SQLITE_BYTES);
  if (before[0] === null) return;
  const db = openEvidenceReader(workspace, 100);
  try {
    const exceeds = (table: string, limit: number) => db.prepare(`SELECT 1 FROM ${table} LIMIT 1 OFFSET ?`).get(limit) !== undefined;
    if (exceeds("sessions", MAX_SESSIONS) || exceeds("evidence_events", MAX_EVENTS)) throw new SubjectHistoryRefused("history-limit");
    if (db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'outcome_events'").get() !== undefined
      && exceeds("outcome_events", MAX_EVENTS)) throw new SubjectHistoryRefused("history-limit");
    if (before.some((stamp, index) => {
      const after = fileStamp(path + ["", "-wal", "-journal"][index], MAX_SQLITE_BYTES);
      return stamp !== after && !(index === 1 && stamp === null && lstatSync(path + "-wal").size === 0);
    })) throw new SubjectHistoryRefused("history-unverified");
  } finally { db.close(); }
}

function jsonlLimits(workspace: string): void {
  const objects = [["events.jsonl", MAX_EVENTS], ["sessions.jsonl", 2 * MAX_SESSIONS]] as const;
  for (const [name, maxLines] of objects) {
    const relative = `.amc/jsonl/${name}`;
    if (fileStamp(join(workspace, relative), MAX_JSONL_BYTES) === null) continue;
    const bytes = readContainedOrNull(workspace, relative, MAX_JSONL_BYTES);
    if (bytes === null) throw new SubjectHistoryRefused("history-unverified");
    let lines = bytes.length > 0 && bytes[bytes.length - 1] !== 10 ? 1 : 0;
    for (const byte of bytes) if (byte === 10 && ++lines > maxLines) throw new SubjectHistoryRefused("history-limit");
  }
}

/**
 * Preflight caps discovery and bounds the existing full-chain verifier's normal case.
 * The existing history reader fences changes during verification. SQLite still needs
 * its coordination sidecars. The supported workspace is controlled by its operator.
 */
export function readBoundedSubjectEvidence(workspacePath: string, expectedMonitorFingerprint?: string): BoundedSubjectEvidence {
  return readBoundedSubjectSnapshot(workspacePath, subjectSearchDeadline(), expectedMonitorFingerprint);
}

function readBoundedSubjectSnapshot(workspacePath: string, deadline: number, expectedMonitorFingerprint?: string) {
  checkDeadline(deadline);
  try {
    const workspace = realpathSync(workspacePath);
    if (!lstatSync(join(workspace, ".amc")).isDirectory()) throw new SubjectHistoryRefused("history-unverified");
    const marker = fileStamp(join(workspace, ".amc", "session-store.json"), 4096);
    sqliteLimits(workspace);
    jsonlLimits(workspace);
    if (performance.now() > deadline) throw new SubjectHistoryRefused("time-limit");
    const { history, checkedStoreSessionCount } = loadBoundedSubjectSearchHistory({ workspace,
      ...(expectedMonitorFingerprint === undefined ? {} : { expectedMonitorFingerprint }) }, {
      sqlite: { rows: MAX_EVENTS, sessions: MAX_SESSIONS, fileBytes: MAX_SQLITE_BYTES },
      jsonl: { rows: MAX_EVENTS, sessions: MAX_SESSIONS, fileBytes: MAX_JSONL_BYTES }
    });
    const { monitorFingerprint, anchored } = history.verification.trustRoot;
    if (history.events.length > MAX_EVENTS || history.sessions.length > MAX_SESSIONS) throw new SubjectHistoryRefused("history-limit");
    if (performance.now() > deadline) throw new SubjectHistoryRefused("time-limit");
    if (monitorFingerprint === null || fileStamp(join(workspace, ".amc", "session-store.json"), 4096) !== marker) {
      throw new SubjectHistoryRefused("history-unverified");
    }
    const { quarantinedSessions, checkedStoreEventCount } = history.verification;
    return { workspace, rows: history.events, storeHeadEventHash: history.storeHeadEventHash, quarantinedSessions,
      rowsChecked: checkedStoreEventCount, sessionsChecked: checkedStoreSessionCount,
      sealedSessionIds: new Set(history.sessions.filter(row => row.ended_ts !== null).map(row => row.session_id)), monitorFingerprint, anchored };
  } catch (error) {
    if (error instanceof SubjectHistoryRefused) throw error;
    if (error instanceof SessionHistoryLimit) throw new SubjectHistoryRefused("history-limit");
    throw new SubjectHistoryRefused("history-unverified", recoveryDetail(error));
  }
}
