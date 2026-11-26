/**
 * Which machine-local scope a workspace's head anchor lives under (HP-56 review F3).
 *
 * Marks are keyed by the workspace's path. A path is spelled as the file system stores it (`realpathSync.native`), so a
 * different-case spelling passed by an API or SDK caller reads the same marks. This machine also keeps a reverse index
 * from a store's identity (the hash of its first evidence-ledger row) to the paths it anchored it at. A store verified
 * at a path that never anchored it, but that this machine anchored at another path (a moved folder, a folder reached
 * through a symlink, a copy), is checked against that path's marks, and the report names the other path. Evidence
 * written there raises no mark of the other path: a copy cannot move the original's record, and a moved folder keeps
 * the record it had until a person accepts it at its new place.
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

/** Another path at which this machine anchored this store, when this path anchored none. Throws when unreadable. */
export function anchoredElsewhere(workspace: string): string | null {
  if (readHighWater(pathRecordKey(ownScope(workspace))) !== null) return null;
  const key = storeKey(workspace);
  if (key === null) return null;
  const me = nativeWorkspacePath(workspace);
  return (readIndex()[key] ?? []).find(path => path !== me && readHighWater(pathRecordKey(recordedScope(path))) !== null) ?? null;
}

/** The scope this workspace's marks live under: its own, or the other path's that anchored its store. */
export function anchorScope(workspace: string): { scope: string; anchoredAt: string | null } {
  try {
    const other = anchoredElsewhere(workspace);
    return other === null ? { scope: ownScope(workspace), anchoredAt: null } : { scope: recordedScope(other), anchoredAt: other };
  } catch { return { scope: ownScope(workspace), anchoredAt: null }; }
}
