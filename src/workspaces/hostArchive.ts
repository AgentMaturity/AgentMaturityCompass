import { randomUUID } from "node:crypto";
import { lstatSync, mkdirSync, realpathSync, renameSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { acquireControlFileLock } from "../lifecycle/controlFileLock.js";
import { holdVerdict, withHostedHoldTransition } from "../residency/legalHoldRegistry.js";
import { getWorkspaceRecord, openHostDb, recordWorkspaceArchive } from "./hostDb.js";
import { normalizeWorkspaceId } from "./workspaceId.js";
import { hostDeletedWorkspacesDir, hostWorkspaceDir } from "./workspacePaths.js";

export class WorkspaceArchiveError extends Error {
  constructor(readonly code: "ARCHIVE_UNAVAILABLE" | "ARCHIVE_INCOMPLETE" | "ARCHIVE_HOLD") {
    super(code === "ARCHIVE_HOLD"
      ? "Archive refused. Check legal holds and the workspace register before moving this folder."
      : code === "ARCHIVE_UNAVAILABLE"
      ? "Workspace or archive directory unavailable. Check its status and folders."
      : "Archive incomplete. Keep the workspace suspended. Inspect the host audit and both directories before using the offline --resume option.");
  }
}

function directory(path: string) {
  const stat = lstatSync(path, { bigint: true });
  if (!stat.isDirectory() || realpathSync(path) !== path) throw new WorkspaceArchiveError("ARCHIVE_UNAVAILABLE");
  return stat;
}

function identity(path: string) {
  const root = directory(path);
  const amc = directory(join(path, ".amc"));
  return [root.dev, root.ino, amc.dev, amc.ino].join("/");
}

function present(path: string): boolean {
  return !!lstatSync(path, { throwIfNoEntry: false });
}

// Only reuse the path from the original host transaction. Never accept a path from a client.
function recorded(hostDir: string, workspaceId: string, status: "SUSPENDED" | "DELETED") {
  const handle = openHostDb(hostDir);
  try {
    const event = status === "SUSPENDED" ? "WORKSPACE_ARCHIVE_STARTED" : "WORKSPACE_DELETED";
    const row = handle.db.prepare(`SELECT a.meta_json FROM host_audit a
      JOIN workspaces w ON w.workspace_id = json_extract(a.meta_json, '$.workspaceId')
      WHERE w.workspace_id = ? AND w.status = ? AND a.event_type = ? ORDER BY a.rowid DESC LIMIT 1`)
      .get(workspaceId, status, event) as { meta_json: string } | undefined;
    if (!row) throw new WorkspaceArchiveError("ARCHIVE_UNAVAILABLE");
    const { tombstone, folderIdentity } = JSON.parse(row.meta_json) as Record<string, unknown>;
    const parent = hostDeletedWorkspacesDir(hostDir);
    if (typeof tombstone !== "string" || typeof folderIdentity !== "string") throw new WorkspaceArchiveError("ARCHIVE_UNAVAILABLE");
    const slot = basename(dirname(dirname(tombstone)));
    if (tombstone !== join(parent, slot, "workspaces", workspaceId) || !slot.startsWith(workspaceId + "_") ||
        !/^[a-z0-9-]+_\d+_[0-9a-f-]{36}$/.test(slot)) throw new WorkspaceArchiveError("ARCHIVE_UNAVAILABLE");
    return { tombstone, folderIdentity };
  } finally { handle.close(); }
}

/** Hold across startup, request handling and the last completed writer. */
export function hostLifecycleLock(host: string): () => void {
  return acquireControlFileLock({ root: realpathSync(host), name: "host-workspaces", timeoutMs: 0 });
}

/** Check before shutting down the active runtime. The final check is under the writer lock. */
export function checkWorkspaceArchive(host: string, id: string): void {
  try {
    const hostDir = realpathSync(host);
    const source = hostWorkspaceDir(hostDir, normalizeWorkspaceId(id));
    if (getWorkspaceRecord(hostDir, id)?.status !== "ACTIVE" ||
        directory(source).dev !== directory(hostDeletedWorkspacesDir(hostDir)).dev) throw new WorkspaceArchiveError("ARCHIVE_UNAVAILABLE");
    directory(join(source, ".amc"));
    if (holdVerdict({ workspace: source }).verdict !== "clear") throw new WorkspaceArchiveError("ARCHIVE_HOLD");
  } catch (error) {
    if (error instanceof WorkspaceArchiveError) throw error;
    throw new WorkspaceArchiveError("ARCHIVE_UNAVAILABLE");
  }
}

/** Move a stopped workspace, or finish an interrupted transaction during offline recovery. */
export function archiveHostWorkspace(host: string, id: string, actor: string | null, resume = false): string {
  const workspaceId = normalizeWorkspaceId(id);
  const source = hostWorkspaceDir(realpathSync(host), workspaceId);
  return withHostedHoldTransition(source, () => moveWorkspace(host, workspaceId, actor, resume), 0);
}

function moveWorkspace(host: string, workspaceId: string, actor: string | null, resume: boolean): string {
  let started = false;
  try {
    const hostDir = realpathSync(host);
    if (!resume && getWorkspaceRecord(hostDir, workspaceId)?.status !== "ACTIVE") throw new WorkspaceArchiveError("ARCHIVE_UNAVAILABLE");
    const source = hostWorkspaceDir(hostDir, workspaceId);
    const parent = hostDeletedWorkspacesDir(hostDir);
    const archive = directory(parent);
    const intent = resume ? recorded(hostDir, workspaceId, "SUSPENDED") : {
      // The workspace ID in the final workspaces/<id> pair scopes the signed key lists.
      tombstone: join(parent, `${workspaceId}_${Date.now()}_${randomUUID()}`, "workspaces", workspaceId),
      folderIdentity: identity(source),
    };
    const { tombstone, folderIdentity } = intent;
    const details = { hostDir, workspaceId, actor, tombstone, folderIdentity };
    const slot = dirname(dirname(tombstone));
    if (!resume && (directory(source).dev !== archive.dev || present(slot))) throw new WorkspaceArchiveError("ARCHIVE_UNAVAILABLE");
    if (present(source)) {
      if (identity(source) !== folderIdentity) throw new WorkspaceArchiveError("ARCHIVE_UNAVAILABLE");
      if (holdVerdict({ workspace: source }).verdict !== "clear") throw new WorkspaceArchiveError("ARCHIVE_HOLD");
    }
    started = resume || recordWorkspaceArchive({ ...details, stage: "start" });
    if (!started) throw new WorkspaceArchiveError("ARCHIVE_UNAVAILABLE");
    for (const path of [slot, dirname(tombstone)]) {
      if (!present(path)) mkdirSync(path, { mode: 0o700 });
      if (directory(path).dev !== archive.dev) throw new WorkspaceArchiveError("ARCHIVE_INCOMPLETE");
    }
    if (present(source)) {
      if (present(tombstone) || identity(source) !== folderIdentity || directory(source).dev !== archive.dev) {
        throw new WorkspaceArchiveError("ARCHIVE_INCOMPLETE");
      }
      renameSync(source, tombstone);
    }
    if (present(source) || identity(tombstone) !== folderIdentity ||
        !recordWorkspaceArchive({ ...details, stage: "complete" })) throw new WorkspaceArchiveError("ARCHIVE_INCOMPLETE");
    return tombstone;
  } catch (error) {
    if (error instanceof WorkspaceArchiveError && error.code === "ARCHIVE_HOLD") throw error;
    throw new WorkspaceArchiveError(started ? "ARCHIVE_INCOMPLETE" : "ARCHIVE_UNAVAILABLE");
  }
}

/** Refuse purges of legacy unverified, suspended, absent or redirected archives. */
export function verifiedArchivedDirectory(host: string, id: string): string {
  const hostDir = realpathSync(host);
  const workspaceId = normalizeWorkspaceId(id);
  directory(hostDeletedWorkspacesDir(hostDir));
  const { tombstone, folderIdentity } = recorded(hostDir, workspaceId, "DELETED");
  if (present(hostWorkspaceDir(hostDir, workspaceId)) || !present(tombstone) || identity(tombstone) !== folderIdentity) {
    throw new WorkspaceArchiveError("ARCHIVE_UNAVAILABLE");
  }
  return tombstone;
}
