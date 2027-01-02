import { cpSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";
import { hostLifecycleLock, archiveHostWorkspace, verifiedArchivedDirectory } from "./hostArchive.js";
import { withLegalHoldLock, holdVerdict } from "../residency/legalHoldRegistry.js";
import { initWorkspace } from "../workspace.js";
import { pathExists } from "../utils/fs.js";
import {
  appendHostAudit,
  createHostUser,
  createWorkspaceRecord,
  disableHostUser,
  grantMembership,
  initHostDb,
  listHostUsers,
  listWorkspaceRecords,
  revokeMembershipRole
} from "./hostDb.js";
import { normalizeWorkspaceId } from "./workspaceId.js";
import { hostDbPath, hostWorkspaceDir } from "./workspacePaths.js";

export function hostInitCli(hostDir: string): void {
  initHostDb(hostDir);
}

export function hostUserAddCli(params: {
  hostDir: string;
  username: string;
  password: string;
  isHostAdmin?: boolean;
}): void {
  createHostUser({
    hostDir: params.hostDir,
    username: params.username,
    password: params.password,
    isHostAdmin: params.isHostAdmin
  });
}

export function hostUserDisableCli(hostDir: string, username: string): void {
  disableHostUser(hostDir, username);
}

export function hostWorkspaceCreateCli(params: {
  hostDir: string;
  workspaceId: string;
  name: string;
}): string {
  const workspaceId = normalizeWorkspaceId(params.workspaceId);
  createWorkspaceRecord({
    hostDir: params.hostDir,
    workspaceId,
    name: params.name
  });
  const dir = hostWorkspaceDir(params.hostDir, workspaceId);
  if (!pathExists(join(dir, ".amc"))) {
    initWorkspace({ workspacePath: dir, trustBoundaryMode: "isolated", startingRules: true });
  }
  appendHostAudit(params.hostDir, "WORKSPACE_CREATED", null, {
    workspaceId
  });
  return dir;
}

export function hostWorkspaceDeleteCli(hostDir: string, workspaceId: string, options: { resume?: boolean } = {}): string {
  const release = hostLifecycleLock(hostDir);
  try { return archiveHostWorkspace(hostDir, workspaceId, null, options.resume); }
  finally { release(); }
}

export function hostWorkspacePurgeCli(hostDir: string, workspaceId: string): void {
  const release = hostLifecycleLock(hostDir);
  try { purgeWhileStopped(hostDir, workspaceId); }
  finally { release(); }
}

function purgeWhileStopped(hostDir: string, workspaceId: string): void {
  const id = normalizeWorkspaceId(workspaceId);
  const retained = verifiedArchivedDirectory(hostDir, id);
  withLegalHoldLock(retained, () => {
    // A workspace purge includes every session, blob and receipt. A scoped
    // target here would miss holds on other kinds of data in the same tree.
    const verdict = holdVerdict({ workspace: retained });
    if (verdict.verdict !== "clear" || verdict.warning) {
      appendHostAudit(hostDir, "WORKSPACE_PURGE_BLOCKED", null, {
        workspaceId: id, reason: verdict.verdict === "held" ? "held" : "unverified"
      });
      throw new Error("Purge refused. A verified legal hold register for the retained folder must show no applicable holds.");
    }
    appendHostAudit(hostDir, "WORKSPACE_PURGE_STARTED", null, { workspaceId: id, registryDigest: verdict.registryDigest });
    if (verifiedArchivedDirectory(hostDir, id) !== retained) throw new Error("The retained folder changed.");
    rmSync(retained, { recursive: true });
  });

  appendHostAudit(hostDir, "WORKSPACE_PURGED", null, {
    workspaceId: id
  });
}

export function hostMembershipGrantCli(params: {
  hostDir: string;
  username: string;
  workspaceId: string;
  role: "OWNER" | "OPERATOR" | "AUDITOR" | "VIEWER";
}): void {
  grantMembership(params);
}

export function hostMembershipRevokeCli(params: {
  hostDir: string;
  username: string;
  workspaceId: string;
  role: "OWNER" | "OPERATOR" | "AUDITOR" | "VIEWER";
}): void {
  revokeMembershipRole(params);
}

export function hostListCli(hostDir: string): {
  users: ReturnType<typeof listHostUsers>;
  workspaces: ReturnType<typeof listWorkspaceRecords>;
} {
  if (!pathExists(hostDbPath(hostDir))) throw new Error("No host here. Use the folder you set up with amc host init.");
  return {
    users: listHostUsers(hostDir),
    workspaces: listWorkspaceRecords(hostDir)
  };
}

export function hostMigrateCli(params: {
  fromWorkspaceDir: string;
  hostDir: string;
  workspaceId: string;
  move?: boolean;
  username?: string;
  workspaceName?: string;
}): { workspaceId: string; workspaceDir: string } {
  const workspaceId = normalizeWorkspaceId(params.workspaceId);
  const from = params.fromWorkspaceDir;
  if (!pathExists(join(from, ".amc"))) {
    throw new Error(`Not an AMC workspace: ${from}`);
  }
  createWorkspaceRecord({
    hostDir: params.hostDir,
    workspaceId,
    name: params.workspaceName?.trim() || workspaceId
  });
  const target = hostWorkspaceDir(params.hostDir, workspaceId);
  if (pathExists(target)) {
    throw new Error(`Target workspace already exists: ${target}`);
  }
  if (params.move) {
    renameSync(from, target);
  } else {
    cpSync(from, target, { recursive: true, force: false });
  }
  if (params.username && params.username.trim().length > 0) {
    grantMembership({
      hostDir: params.hostDir,
      username: params.username.trim(),
      workspaceId,
      role: "OWNER"
    });
    grantMembership({
      hostDir: params.hostDir,
      username: params.username.trim(),
      workspaceId,
      role: "AUDITOR"
    });
  }
  appendHostAudit(params.hostDir, "WORKSPACE_MIGRATED", params.username?.trim() || null, {
    workspaceId,
    fromWorkspaceDir: from,
    moved: Boolean(params.move)
  });
  return {
    workspaceId,
    workspaceDir: target
  };
}
