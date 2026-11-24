import Database from "better-sqlite3";
import { lstatSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { readContainedOrNull } from "../utils/containedFs.js";
import type { EvidenceEvent } from "../types.js";
import { loadBoundedSessionEventHistory, SessionHistoryLimit } from "./sessionEventHistory.js";

const MAX_EVENTS = 2048;
const MAX_SESSIONS = 1000;
const MAX_SQLITE_BYTES = 32 * 1024 * 1024;
const MAX_JSONL_BYTES = 8 * 1024 * 1024;
export const SUBJECT_SEARCH_MILLISECONDS = 3000;

export type SubjectHistoryRefusal = "history-limit" | "history-unverified" | "time-limit";

export class SubjectHistoryRefused extends Error {
  constructor(readonly code: SubjectHistoryRefusal) { super("Signed session history could not be searched within its safety limits."); }
}

interface BoundedSubjectEvidence {
  readonly workspace: string;
  readonly rows: readonly EvidenceEvent[];
  readonly storeHeadEventHash: string;
  readonly sealedSessionIds: ReadonlySet<string>;
  readonly monitorFingerprint: string;
  readonly anchored: boolean;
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
  const db = new Database(path, { readonly: true, fileMustExist: true, timeout: 100 });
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
  const deadline = performance.now() + SUBJECT_SEARCH_MILLISECONDS;
  try {
    const workspace = realpathSync(workspacePath);
    if (!lstatSync(join(workspace, ".amc")).isDirectory()) throw new SubjectHistoryRefused("history-unverified");
    const marker = fileStamp(join(workspace, ".amc", "session-store.json"), 4096);
    sqliteLimits(workspace);
    jsonlLimits(workspace);
    if (performance.now() > deadline) throw new SubjectHistoryRefused("time-limit");
    const history = loadBoundedSessionEventHistory({ workspace,
      ...(expectedMonitorFingerprint === undefined ? {} : { expectedMonitorFingerprint }) }, {
      sqlite: { rows: MAX_EVENTS, fileBytes: MAX_SQLITE_BYTES },
      jsonl: { rows: MAX_EVENTS, sessions: MAX_SESSIONS, fileBytes: MAX_JSONL_BYTES }
    });
    const { monitorFingerprint, anchored } = history.verification.trustRoot;
    if (history.events.length > MAX_EVENTS || history.sessions.length > MAX_SESSIONS) throw new SubjectHistoryRefused("history-limit");
    if (performance.now() > deadline) throw new SubjectHistoryRefused("time-limit");
    if (monitorFingerprint === null || fileStamp(join(workspace, ".amc", "session-store.json"), 4096) !== marker) {
      throw new SubjectHistoryRefused("history-unverified");
    }
    return { workspace, rows: history.events, storeHeadEventHash: history.storeHeadEventHash,
      sealedSessionIds: new Set(history.sessions.filter(row => row.ended_ts !== null).map(row => row.session_id)), monitorFingerprint, anchored };
  } catch (error) {
    if (error instanceof SubjectHistoryRefused) throw error;
    if (error instanceof SessionHistoryLimit) throw new SubjectHistoryRefused("history-limit");
    throw new SubjectHistoryRefused("history-unverified");
  }
}
