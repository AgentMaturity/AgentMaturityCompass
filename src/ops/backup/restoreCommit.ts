import { lstatSync, mkdtempSync, readdirSync, renameSync } from "node:fs";
import { basename, join } from "node:path";
import Database from "better-sqlite3";
import { UNSIGNED_EVIDENCE_STORE } from "../../ledger/ledgerConnection.js";
import { isWorkspaceControlFile } from "../../lifecycle/restoreLock.js";
import { withContainedJsonlReads } from "../../persistence/jsonl/containedJsonl.js";
import { readSessionRecords } from "../../persistence/jsonl/sessionRecords.js";
import type { SessionRecord } from "../../types.js";
import { jsonlLockPath } from "../../persistence/jsonl/jsonlEventLog.js";
import { assertJsonlWriterAvailable } from "../../persistence/jsonl/jsonlWriterLock.js";
import { readStoreHead, sqliteStoreHistory, type HeadAnchorBackend } from "../../session/ledgerHeadAnchor.js";
import { processRunning, readStudioState } from "../../studio/studioState.js";
import { containedExists } from "../../utils/containedFs.js";
import { workspaceIdFromDirectory } from "../../workspaces/workspaceId.js";

/** The operator signs admissions. Checkpoints and key revocations belong to the recovered workspace. */
export function restoreStage(scratch: string, destination: string): string {
  const id = workspaceIdFromDirectory(destination);
  // id is a validated workspace name or the fixed default. Only the random outer folder is cleaned up.
  return workspaceIdFromDirectory(scratch) === id ? scratch : join(scratch, "workspaces", id, basename(scratch));
}

/** A session can open and seal without advancing the event chain. An open session may have closed in the backup. */
function requireSession(backend: HeadAnchorBackend, current: SessionRecord, staged?: SessionRecord): void {
  const open = current.ended_ts === null && current.session_final_event_hash === null && current.session_seal_sig === null;
  if (!staged || staged.session_id !== current.session_id || staged.started_ts !== current.started_ts ||
      staged.runtime !== current.runtime || staged.binary_path !== current.binary_path || staged.binary_sha256 !== current.binary_sha256 ||
      (!open && (staged.ended_ts !== current.ended_ts || staged.session_final_event_hash !== current.session_final_event_hash ||
        staged.session_seal_sig !== current.session_seal_sig))) {
    throw new Error(`Restore stopped. The destination holds newer or different session records in ${backend}. Keep both copies.`);
  }
}

function requireSqliteSessions(current: Database.Database, stage: string): void {
  const file = ".amc/evidence.sqlite";
  if (!containedExists(stage, file)) throw new Error("Restore stopped. The staged ledger is missing.");
  const db = new Database(join(stage, file), { readonly: true, fileMustExist: true });
  try {
    const find = db.prepare<[string], SessionRecord>("SELECT * FROM sessions WHERE session_id = ?");
    for (const row of current.prepare<[], SessionRecord>("SELECT * FROM sessions").iterate())
      requireSession("sqlite", row, find.get(row.session_id));
  } finally { db.close(); }
}

/** The root lock cannot exclude writers in a second workspace. Check only directories this swap would move. */
function refuseNestedWorkspaces(target: string, stage: string): void {
  const pending = readdirSync(stage).map(name => join(target, name));
  while (pending.length) {
    const dir = pending.pop()!;
    if (!lstatSync(dir, { throwIfNoEntry: false })?.isDirectory()) continue;
    for (const item of readdirSync(dir, { withFileTypes: true })) {
      if (item.name.toLowerCase() === ".amc" || isWorkspaceControlFile(item.name)) throw new Error("Restore stopped. Recover the nested workspace separately, or choose an empty destination.");
      if (item.isDirectory()) pending.push(join(dir, item.name));
    }
  }
}

function requirePrefix(stage: string, backend: HeadAnchorBackend, count: number, last?: string): void {
  if (count && (!last || readStoreHead(stage, backend, count).atMark !== last)) {
    throw new Error(`Restore stopped. The destination holds newer or different evidence in ${backend} at position ${count}. Keep both copies.`);
  }
}

/** Held under the destination writer lock. Never rename an open SQLite connection. */
export function checkOfflineDestination(target: string, stage: string): void {
  const busy = "The destination is still open. Stop Studio and other writers before restoring.";
  const state = readStudioState(target);
  if (state && processRunning(state.pid)) throw new Error(busy);
  refuseNestedWorkspaces(target, stage);
  assertJsonlWriterAvailable(jsonlLockPath(target));
  const log = readStoreHead(target, "jsonl");
  requirePrefix(stage, "jsonl", log.count, log.last);
  withContainedJsonlReads(() => {
    const existing = readSessionRecords(target);
    if (existing.size === 0) return;
    const staged = readSessionRecords(stage);
    for (const [id, row] of existing) requireSession("jsonl", row, staged.get(id));
  });
  checkOfflineLedger(target, UNSIGNED_EVIDENCE_STORE, busy);
  checkOfflineLedger(target, ".amc/evidence.sqlite", busy, stage);
}

function checkOfflineLedger(target: string, file: string, busy: string, stage?: string): void {
  if (!containedExists(target, file)) return;
  for (const suffix of ["-wal", "-shm", "-journal"]) containedExists(target, file + suffix);
  const db = new Database(join(target, file), { fileMustExist: true, timeout: 0 });
  try {
    try {
      db.pragma("locking_mode = EXCLUSIVE");
      db.exec("BEGIN EXCLUSIVE");
    } catch (cause) { throw new Error(busy, { cause }); }
    // Only the signed store can establish continuity. Practice data must still be offline for the swap.
    if (!stage) return;
    const history = sqliteStoreHistory(db);
    requirePrefix(stage, "sqlite", history.eventCount, history.eventHashAt(history.eventCount));
    requireSqliteSessions(db, stage);
  } finally {
    db.close(); // rolls back the read transaction before the swap, while new AMC writers are still excluded
  }
}

/**
 * Moves the staged workspace into place. A new target is one rename. Over an existing one (--force, the same workspace),
 * each staged top-level entry replaces its namesake, which is kept in `<target>/.amc-pre-restore-*` (returned), never
 * deleted; a failed rename puts back everything already moved.
 */
export function commitRestore(stage: string, target: string, existed: boolean): string | null {
  if (!existed) {
    renameSync(stage, target);
    return null;
  }
  let aside: string | null = null;
  const moved: Array<[from: string, to: string]> = [];
  try {
    for (const name of readdirSync(stage)) {
      const live = join(target, name);
      if (lstatSync(live, { throwIfNoEntry: false }) !== undefined) {
        aside ??= mkdtempSync(join(target, ".amc-pre-restore-"));
        renameSync(live, join(aside, name));
        moved.push([join(aside, name), live]);
      }
      renameSync(join(stage, name), live);
      moved.push([live, join(stage, name)]);
    }
  } catch (error) {
    try {
      for (const [from, to] of moved.reverse()) renameSync(from, to);
    } catch (rollback) {
      throw new Error(`restore commit failed (${String(error)}) and could not be rolled back (${String(rollback)}); the previous state is in ${aside ?? "place"}`);
    }
    throw error;
  }
  return aside;
}
