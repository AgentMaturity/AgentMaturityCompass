/**
 * Which machine-local scope a workspace's head anchor lives under (HP-56 review F3).
 *
 * Marks are keyed by the workspace's path, spelled as the file system stores it (`realpathSync.native`), so a
 * different-case spelling or a symlinked path reads the same marks as the folder itself. This machine also keeps a
 * reverse index from a store's identity (the hash of its first evidence-ledger row) to every path it anchored it at.
 * A path is added to that index only when it anchors a store this machine has not anchored anywhere yet (a new
 * workspace), or by a person's accept-head at the new path (re-anchoring a moved folder or a copy that is kept). A
 * write at a path that is not anchored, of a store anchored elsewhere, raises nothing and indexes nothing; verification
 * there reads `reanchor-needed` (exit 3). Verification at any path compares the records of every other path the store is
 * anchored at, so two anchored copies whose heads diverged read as a fork. Nothing is ever pushed out of the index: at
 * its limit a new path is refused, and only a person's accept-head drops a path whose record no longer holds.
 */
import { realpathSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import Database from "better-sqlite3";
import { resolveAmcHome } from "../credentials/credentialsPaths.js";
import { readHighWater, workspaceScope } from "../keys/highWater.js";
import { withControlFileLock } from "../lifecycle/controlFileLock.js";
import { containedExists, ensureContainedDir, readContainedOrNull, writeContained } from "../utils/containedFs.js";
import { sha256Hex } from "../utils/hash.js";
import { canonicalize } from "../utils/json.js";

const INDEX_REL = "state/ledger-head-index.json";
const MAX_INDEX_BYTES = 4 * 1024 * 1024;
const SQLITE_PATH = ".amc/evidence.sqlite";
/** Paths one store may be anchored at on this machine; beyond it a new path is refused, never an old one dropped. */
export const MAX_ANCHORED_PATHS = 16;

/** The path as the file system stores it; a path that does not exist (a moved folder) keeps its resolved spelling. */
export function nativeWorkspacePath(workspace: string): string {
  try { return realpathSync.native(workspace); } catch { return resolve(workspace); }
}

export const pathRecordKey = (scope: string) => `ledger-head-path:${scope}`;
const splitKey = (key: string) => `split:${key}`;
/** The scope of a path as it was recorded (already native): highWater.ts's workspaceScope without resolving it again,
 * so a symlink placed at the recorded path later does not redirect the lookup. */
const recordedScope = (path: string) => sha256Hex(path).slice(0, 16);
const ownScope = (workspace: string) => workspaceScope(nativeWorkspacePath(workspace));

/** The store's identity: the hash of its first evidence-ledger row, or null for an empty or missing ledger. */
function storeKey(workspace: string): string | null {
  if (!containedExists(workspace, SQLITE_PATH)) return null;
  const db = new Database(join(workspace, SQLITE_PATH), { readonly: true, fileMustExist: true, timeout: 100 });
  try {
    const first = db.prepare("SELECT event_hash FROM evidence_events ORDER BY rowid LIMIT 1").pluck().get() as string | undefined;
    return first === undefined ? null : sha256Hex(`amc.ledger-head-store/v1\0${first}`);
  } finally { db.close(); }
}

function readIndex(): Record<string, string[]> {
  const bytes = readContainedOrNull(resolveAmcHome(), INDEX_REL, MAX_INDEX_BYTES);
  if (bytes === null) return {};
  const parsed = JSON.parse(bytes.toString("utf8")) as unknown;
  return parsed !== null && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as Record<string, string[]> : {};
}

/** Whether the store's paths are at the limit and this path is not among them. Throws when unreadable. */
export function anchoredPathsFull(workspace: string): number | null {
  const key = storeKey(workspace);
  const paths = key === null ? [] : readIndex()[key] ?? [];
  return paths.length >= MAX_ANCHORED_PATHS && !paths.includes(nativeWorkspacePath(workspace)) ? paths.length : null;
}

/** Records that this machine anchored the workspace's store at its path; false at the limit or when it cannot be saved. */
export function indexAnchoredPath(workspace: string): boolean {
  try {
    const key = storeKey(workspace), path = nativeWorkspacePath(workspace);
    if (key === null || (readIndex()[key] ?? []).includes(path)) return true;
    const home = resolveAmcHome();
    ensureContainedDir(home, "state");
    return withControlFileLock({ root: dirname(join(home, INDEX_REL)), name: "ledger-head-index", operation: () => {
      const index = readIndex(), paths = index[key] ?? [];
      if (paths.includes(path) || (index[splitKey(key)] ?? []).includes(path)) return true; // a split store is its own
      if (paths.length >= MAX_ANCHORED_PATHS) return false; // fail closed: never push an anchored path out
      writeContained(home, INDEX_REL, canonicalize({ ...index, [key]: [...paths, path] }), 0o600);
      return true;
    } });
  } catch { return false; }
}

/** Whether the store at `path` is still there and is this store (same first row). */
function liveStoreAt(path: string, key: string): boolean {
  try { return storeKey(path) === key; } catch { return false; }
}

/**
 * The other paths at which this machine anchored this store, each with the identity it anchored there, and whether
 * the store is still live there (`live`: the path holds this same store, so this path is a copy; otherwise this path is
 * the store moved). A copy a person split off (accept-head at the copy) checks only its own record. Throws when unreadable.
 */
export function otherAnchoredPaths(workspace: string): Array<{ path: string; scope: string; identity: string; live: boolean }> {
  const key = storeKey(workspace);
  if (key === null) return [];
  const me = nativeWorkspacePath(workspace), index = readIndex();
  if ((index[splitKey(key)] ?? []).includes(me)) return [];
  return (index[key] ?? []).flatMap(path => {
    const record = path === me ? null : readHighWater(pathRecordKey(recordedScope(path)));
    // A recorded path that now leads to this very folder (a symlink put in its place) is this store moved, not a live original.
    return record === null ? [] : [{ path, scope: recordedScope(path), identity: record.sha256, live: nativeWorkspacePath(path) !== me && liveStoreAt(path, key) }];
  });
}

/**
 * A person's accept-head at a copy whose original is live makes it its own store: recorded as a split, so neither path
 * checks the other's record any more (a later divergence is not a fork). False at the limit or when it cannot be saved.
 */
export function splitStoreHere(workspace: string): boolean {
  try {
    const key = storeKey(workspace), path = nativeWorkspacePath(workspace);
    if (key === null) return true;
    const home = resolveAmcHome();
    ensureContainedDir(home, "state");
    return withControlFileLock({ root: dirname(join(home, INDEX_REL)), name: "ledger-head-index", operation: () => {
      const index = readIndex(), splits = index[splitKey(key)] ?? [];
      if (splits.includes(path)) return true;
      if (splits.length >= MAX_ANCHORED_PATHS) return false; // fail closed
      writeContained(home, INDEX_REL, canonicalize({ ...index, [splitKey(key)]: [...splits, path] }), 0o600);
      return true;
    } });
  } catch { return false; }
}

/** The anchored path whose live store this path is an unanchored copy of, or null. Never throws. */
export function liveOriginOfCopy(workspace: string): string | null {
  try {
    if (readHighWater(pathRecordKey(ownScope(workspace))) !== null) return null;
    return otherAnchoredPaths(workspace).find(other => other.live)?.path ?? null;
  } catch { return null; }
}

/** A person's accept-head drops these paths from this store's check (they no longer hold what they recorded). */
export function forgetAnchoredPaths(workspace: string, paths: readonly string[]): boolean {
  try {
    const key = storeKey(workspace);
    if (key === null || paths.length === 0) return true;
    const home = resolveAmcHome();
    withControlFileLock({ root: dirname(join(home, INDEX_REL)), name: "ledger-head-index", operation: () => {
      const index = readIndex();
      writeContained(home, INDEX_REL, canonicalize({ ...index, [key]: (index[key] ?? []).filter(path => !paths.includes(path)) }), 0o600);
    } });
    return true;
  } catch { return false; }
}

/** The scope of this workspace's own marks: its path as stored. */
export const ownHeadScope = ownScope;
