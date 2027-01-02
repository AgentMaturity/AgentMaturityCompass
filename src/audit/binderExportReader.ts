import { closeSync, constants, fstatSync, openSync, readFileSync, realpathSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { MAX_PUBLICATION_SNAPSHOT_BYTES } from "../org/preparedOrgPairs.js";
import { isWithin } from "../utils/pathSafety.js";
import { auditBindersExportsDir } from "./auditPolicyStore.js";

export function verifiedExportsDirectory(workspace: string, ...parts: string[]): string | null {
  try {
    const expected = join(realpathSync(workspace), ".amc", "audit", "binders", "exports", ...parts);
    const actual = realpathSync(join(auditBindersExportsDir(workspace), ...parts));
    return actual === expected && statSync(actual).isDirectory() ? actual : null;
  } catch { return null; }
}

/**
 * The bytes of `file` when it is a regular, singly linked file whose real path lies under the workspace's own
 * `.amc/audit/binders/exports/` with no symbolic link on the way there (P0-55), read through one descriptor that is
 * re-checked against that path after opening; else null. A FIFO, device, hard link or swapped path reads nothing.
 */
export function readExportedBinderBytes(workspace: string, file: string): Buffer | null {
  try {
    const root = verifiedExportsDirectory(workspace);
    if (!root) return null;
    // The real path must be the requested path re-rooted at the real exports dir: no link anywhere below exports.
    const unlinked = join(root, relative(resolve(auditBindersExportsDir(workspace)), file));
    const inside = () => {
      const real = realpathSync(file);
      return real === unlinked && isWithin(root, real) ? real : null;
    };
    const real = inside();
    if (real === null) return null;
    const fd = openSync(real, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const opened = fstatSync(fd);
      const again = inside();
      const now = again === null ? null : statSync(again);
      if (!opened.isFile() || opened.nlink !== 1 || now === null || now.dev !== opened.dev || now.ino !== opened.ino) return null;
      if (opened.size > MAX_PUBLICATION_SNAPSHOT_BYTES) return null;
      const bytes = readFileSync(fd);
      const end = fstatSync(fd);
      if (inside() !== real || bytes.length !== opened.size || end.size !== opened.size ||
          end.mtimeMs !== opened.mtimeMs || end.ctimeMs !== opened.ctimeMs || end.nlink !== 1) return null;
      return bytes;
    } finally {
      closeSync(fd);
    }
  } catch {
    return null;
  }
}
