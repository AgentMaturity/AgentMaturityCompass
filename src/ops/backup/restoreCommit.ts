import { lstatSync, mkdtempSync, readdirSync, renameSync } from "node:fs";
import { basename, join } from "node:path";
import Database from "better-sqlite3";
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

/** Held under the destination writer lock. Never rename an open SQLite connection. */
export function checkOfflineDestination(target: string, stage: string): void {
  const busy = "The destination is still open. Stop Studio and other writers before restoring.";
  const state = readStudioState(target);
  if (state && processRunning(state.pid)) throw new Error(busy);
  const requirePrefix = (backend: HeadAnchorBackend, count: number, last?: string) => {
    if (count && (!last || readStoreHead(stage, backend, count).atMark !== last)) {
      throw new Error(`Restore stopped. The destination holds newer or different evidence in ${backend} at position ${count}. Keep both copies.`);
    }
  };
  assertJsonlWriterAvailable(jsonlLockPath(target));
  const log = readStoreHead(target, "jsonl");
  requirePrefix("jsonl", log.count, log.last);
  const file = ".amc/evidence.sqlite";
  if (!containedExists(target, file)) return;
  for (const suffix of ["-wal", "-shm", "-journal"]) containedExists(target, file + suffix);
  const db = new Database(join(target, file), { fileMustExist: true, timeout: 0 });
  try {
    try {
      db.pragma("locking_mode = EXCLUSIVE");
      db.exec("BEGIN EXCLUSIVE");
    } catch (cause) { throw new Error(busy, { cause }); }
    const history = sqliteStoreHistory(db);
    requirePrefix("sqlite", history.eventCount, history.eventHashAt(history.eventCount));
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
