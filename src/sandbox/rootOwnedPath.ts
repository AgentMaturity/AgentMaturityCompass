import { lstatSync } from "node:fs";
import { dirname } from "node:path";

/**
 * Whether `path` and every folder above it is a real directory (not a symbolic link) owned by a trusted owner (root by
 * default) and not writable by group or others: the sudo-style check that no other user can replace anything on the
 * way to a system file. Throws when a folder on the way cannot be read.
 */
export function rootOwnedDirectories(path: string, trusted: (uid: number) => boolean = uid => uid === 0): boolean {
  for (let current = path; ; current = dirname(current)) {
    const info = lstatSync(current);
    if (!info.isDirectory() || !trusted(info.uid) || (info.mode & 0o022) !== 0) return false;
    if (current === dirname(current)) return true;
  }
}
