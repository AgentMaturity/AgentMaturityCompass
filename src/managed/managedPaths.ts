import { accessSync, constants } from "node:fs";

/**
 * HP-22: where the organisation floor lives, and who may own it. Fixed per platform: no environment variable, config
 * file or flag moves the folder or relaxes the owner check, so a workspace (or an agent running as the same user)
 * cannot point AMC at a folder it controls. Windows has no organisation folder in this version.
 *
 * This module is the only seam tests replace: they point the folder at a temporary one and accept their own uid as
 * the owner, so the loader's checks run against real files without a root-owned folder.
 */
export const MANAGED_DIR: string | null = process.platform === "darwin" ? "/Library/Application Support/AMC/managed"
  : process.platform === "linux" ? "/etc/amc/managed" : null;

/** Only root may own the folder, its two files and every folder above it. */
export function trustedOwner(uid: number): boolean {
  return uid === 0;
}

/**
 * Whether this process could write `path` by any route the mode bits alone do not show (group membership, a macOS ACL).
 * A process running as root can write anything, so for it the question has no answer that helps: false (a documented
 * limit). Throws on an error that is not a plain "no".
 */
export function writableByThisProcess(path: string): boolean {
  if (process.getuid?.() === 0) return false;
  try {
    accessSync(path, constants.W_OK);
    return true;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "EACCES" || code === "EPERM" || code === "EROFS") return false;
    throw error;
  }
}
