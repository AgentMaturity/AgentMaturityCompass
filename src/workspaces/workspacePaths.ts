import { lstatSync, realpathSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { ensureDir, pathExists } from "../utils/fs.js";
import { physicalPathWithMissingSuffix } from "../utils/pathSafety.js";
import { normalizeWorkspaceId } from "./workspaceId.js";

export function hostDbPath(hostDir: string): string {
  return join(hostDir, "host.db");
}

/** The host owns every workspace beneath its managed directory, including retained
 * copies. Resolve parent aliases even when a previously archived path is absent. */
export function assertStandaloneWorkspace(workspace: string): void {
  const root = physicalPathWithMissingSuffix(workspace);
  for (let parent = root; parent !== dirname(parent); parent = dirname(parent)) {
    if (basename(parent) !== "workspaces") continue;
    try { lstatSync(hostDbPath(dirname(parent))); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
      throw error;
    }
    throw new Error("This is a hosted workspace. Start Studio with its host directory and open the workspace through the host.");
  }
}

function hostLogsDir(hostDir: string): string {
  return join(hostDir, "logs");
}

function hostTmpDir(hostDir: string): string {
  return join(hostDir, "tmp");
}

function hostWorkspacesDir(hostDir: string): string {
  return join(hostDir, "workspaces");
}

export function hostDeletedWorkspacesDir(hostDir: string): string {
  return join(hostDir, "workspaces", "_deleted");
}

export function hostWorkspaceDir(hostDir: string, workspaceId: string): string {
  return join(hostWorkspacesDir(hostDir), normalizeWorkspaceId(workspaceId));
}

export function ensureHostDirLayout(hostDir: string): void {
  ensureDir(hostDir);
  ensureDir(hostLogsDir(hostDir));
  ensureDir(hostTmpDir(hostDir));
  ensureDir(hostWorkspacesDir(hostDir));
  ensureDir(hostDeletedWorkspacesDir(hostDir));
}

function normalizeInside(base: string, target: string): string {
  const rootResolved = resolve(base);
  ensureDir(rootResolved);
  const rootReal = realpathSync(rootResolved);
  const targetResolved = resolve(target);
  if (!pathExists(targetResolved)) {
    ensureDir(targetResolved);
  }
  const targetReal = realpathSync(targetResolved);
  if (targetReal !== rootReal && !targetReal.startsWith(`${rootReal}/`)) {
    throw new Error(`Path escape detected: ${targetReal} is outside ${rootReal}`);
  }
  return targetReal;
}

export function assertWorkspacePathInsideHost(hostDir: string, workspaceDir: string): string {
  return normalizeInside(hostDir, workspaceDir);
}

