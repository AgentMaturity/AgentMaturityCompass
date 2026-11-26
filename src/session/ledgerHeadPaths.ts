/**
 * Which machine-local scope a workspace's head anchor lives under (HP-56 review F3).
 *
 * Marks are keyed by the workspace's path, spelled as the file system stores it (`realpathSync.native`), so a
 * different-case spelling or a symlinked path reads the same marks as the folder itself. This machine also keeps a
 * reverse index from a store's identity (the hash of its first evidence-ledger row) to every path it anchored it at.
 * Writes always raise marks under the path written at. Verification compares the marks of every other path this
 * machine anchored the same store at, too: a moved folder keeps the old path's record checked beside its own, and two
 * live copies whose heads diverged read as a fork. A person drops another path from the check with accept-head.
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

/** The path as the file system stores it; a path that does not exist (a moved folder) keeps its resolved spelling. */
export function nativeWorkspacePath(workspace: string): string {
  try { return realpathSync.native(workspace); } catch { return resolve(workspace); }
}

export const pathRecordKey = (scope: string) => `ledger-head-path:${scope}`;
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

/** Records that this machine anchored the workspace's store at its path. Never throws. */
export function indexAnchoredPath(workspace: string): void {
  try {
    const key = storeKey(workspace), path = nativeWorkspacePath(workspace);
    if (key === null || (readIndex()[key] ?? []).includes(path)) return;
    const home = resolveAmcHome();
    ensureContainedDir(home, "state");
    withControlFileLock({ root: dirname(join(home, INDEX_REL)), name: "ledger-head-index", operation: () => {
      const index = readIndex();
      if ((index[key] ?? []).includes(path)) return;
      writeContained(home, INDEX_REL, canonicalize({ ...index, [key]: [...(index[key] ?? []), path].slice(-16) }), 0o600);
    } });
  } catch { /* availability first: verification reports what it finds */ }
}

/** The other paths at which this machine anchored this store, each with the identity it anchored there. Throws when unreadable. */
export function otherAnchoredPaths(workspace: string): Array<{ path: string; scope: string; identity: string }> {
  const key = storeKey(workspace);
  if (key === null) return [];
  const me = nativeWorkspacePath(workspace);
  return (readIndex()[key] ?? []).flatMap(path => {
    const record = path === me ? null : readHighWater(pathRecordKey(recordedScope(path)));
    return record === null ? [] : [{ path, scope: recordedScope(path), identity: record.sha256 }];
  });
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
