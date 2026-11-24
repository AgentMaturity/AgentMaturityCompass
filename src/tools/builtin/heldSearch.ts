/**
 * HP-36 fifth and sixth review: `glob` and `grep` for a confined call (an eval attempt) walk INSIDE the held attempt
 * folder, with the native walk itself.
 *
 * The ToolHub pinned reader's child process (a worker thread cannot change its working folder) runs the ordinary scans
 * and the ordinary walk (`walkWorkspace`, so ignore files, default pruning and `includeIgnored` behave exactly as in a
 * native search) with file system operations that, under the attempt folder, work from inside a chain entered by
 * `withPinnedDirectory` (the saved root by device and inode, each folder by name, a moved folder refused): folders are
 * listed from inside themselves, links are never followed, and files are read by the ToolHub pinned reader
 * (`readInPinnedDirectory`), at most the bytes the scan still has budget for. A start folder that cannot be verified
 * fails the search; a folder below it that cannot be entered makes the result say it is incomplete, never a silent skip.
 * Only the ignore files of the workspace folders above the attempt folder are read by path, as the native walk does.
 */
import { lstatSync, readdirSync, realpathSync, statSync, type Dirent } from "node:fs";
import { relative, sep } from "node:path";
import { readBinding, readInPinnedDirectory } from "../../toolhub/toolhubExecutors/pinnedReadBinding.js";
import { readRegularFile } from "./fsRegularFile.js";
import type { GrepArgs, ScanResult } from "./grepScan.js";
import { withPinnedDirectory } from "./pinnedDirectory.js";
import { readWorkspaceFile, walkWorkspace, type SearchIo, type WalkOps, type WorkspaceFile } from "./workspaceWalk.js";

interface HeldRoot { readonly path: string; readonly dev: string; readonly ino: string }
export interface HeldSearchJob { readonly kind: "grep" | "glob"; readonly args: Record<string, unknown>; readonly root: HeldRoot; readonly workspace: string }

const codeOf = (error: unknown): string => {
  const code = (error as NodeJS.ErrnoException).code;
  return typeof code === "string" && /^[A-Z][A-Z0-9_]{1,63}$/.test(code) ? code : "EIO";
};

/** The file system view the native walk and scans use, held inside the attempt folder. */
function heldIo(workspace: string, root: HeldRoot): SearchIo {
  const rootIdentity = { dev: BigInt(root.dev), ino: BigInt(root.ino) };
  /** The folder chain below the attempt root, or null for a path above it (a workspace folder). */
  const chainOf = (path: string): string[] | null => {
    const rel = relative(root.path, path);
    if (rel === "") return [];
    return rel.startsWith("..") || rel.startsWith(sep) ? null : rel.split(sep);
  };
  const inside = <T>(chain: readonly string[], act: () => T): T => withPinnedDirectory(root.path, chain, false, act, { rootIdentity, restore: false });
  const leafStat = (full: string) => { const chain = chainOf(full)!; const leaf = chain.pop()!; return inside(chain, () => lstatSync(`./${leaf}`)); };
  const read = (ws: string, path: string, maxBytes: number, maxFileBytes = maxBytes): WorkspaceFile | null => {
    const full = `${ws}${sep}${path}`;
    if (chainOf(full) === null) return readWorkspaceFile(ws, path, maxBytes, maxFileBytes); // an ignore file above the attempt folder
    try {
      const binding = readBinding(root, full);
      if (binding.identity === null) return null;
      let size = 0, links = 1;
      const bytes = readInPinnedDirectory({ root, path: full, folders: binding.folders, identity: binding.identity, end: "0" }, (leaf, identity) => {
        const stat = lstatSync(leaf);
        size = stat.size; links = stat.nlink;
        // Only the bytes the scan still has budget for are read; the verified size tells oversized and partial apart.
        return size > maxFileBytes ? Buffer.alloc(0) : readRegularFile(leaf, Math.min(size, maxBytes), identity);
      });
      return { bytes, size, complete: bytes.length === size, links };
    } catch { return null; } // a file that changed or moved is skipped (the native read does the same), never read from elsewhere
  };
  const ops: WalkOps = {
    isRealDirectory: (path) => {
      const chain = chainOf(path);
      if (chain === null) return false;
      try { return inside(chain, () => true); } catch (error) {
        const code = codeOf(error);
        // A missing start: the native walk's own check, so the error reads exactly as in a native search.
        if (code === "ENOENT" || code === "ENOTDIR") return realpathSync.native(path) === path && statSync(path).isDirectory();
        throw Object.assign(new Error(`the confined folder could not be verified (${code})`), { code });
      }
    },
    list: (dir) => {
      const chain = chainOf(dir);
      if (chain === null) return { refused: "ERR_AMC_OUTSIDE_CONFINED_FOLDER" };
      try { return inside(chain, () => readdirSync(".", { withFileTypes: true })) as Dirent[]; } catch (error) { return { refused: codeOf(error) }; }
    },
    fileFits: (full, maxFileBytes) => {
      try { const stat = leafStat(full); return stat.isFile() && stat.size <= maxFileBytes; } catch { return false; } // gone or moved: not listed
    },
    read
  };
  return {
    walk: (ws, limits) => walkWorkspace(ws, limits, ops),
    read,
    modified: (ws, paths) => new Map(paths.map((path) => {
      try { return [path, leafStat(`${ws}${sep}${path}`).mtimeMs]; } catch { return [path, -1]; } // as the native view: unknown time last
    }))
  };
}

/** In the pinned child: one confined glob or grep inside the held folder (src/toolhub/toolhubExecutors/pinnedRead.ts). */
export async function scanHeld(job: HeldSearchJob): Promise<ScanResult> {
  const { scanGrep } = await import("./grepScan.js");
  const { scanGlob } = await import("./grepWorker.js");
  const io = heldIo(job.workspace, job.root);
  try {
    return job.kind === "grep" ? scanGrep(job.workspace, job.args as unknown as GrepArgs, io) : scanGlob({ kind: "glob", workspace: job.workspace, args: job.args as never }, io);
  } catch (error) { return { ok: false, output: `[amc: search failed: ${error instanceof Error ? error.message : String(error)}; results incomplete]` }; }
}
