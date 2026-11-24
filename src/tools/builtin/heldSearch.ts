/**
 * HP-36 fifth review: `glob` and `grep` for a confined call (an eval attempt) walk INSIDE the held attempt folder.
 *
 * The ToolHub pinned reader's child process (a worker thread cannot change its working folder) runs the ordinary scans with a held
 * file system view: every directory is listed from inside a chain entered by `withPinnedDirectory` (the saved root by
 * device and inode, each folder by name, a moved folder refused), entries that are links are never followed, and every
 * file is read by the ToolHub pinned reader (`readInPinnedDirectory`: folder identities checked at each step, the leaf
 * opened without following). Nothing is looked up by an absolute path under the attempt folder's name, so a folder put
 * at that name in between is never walked or read. Paths shown stay workspace-relative (`prefix` + the held path).
 */
import { lstatSync, readdirSync, type Dirent } from "node:fs";
import { join } from "node:path";
import { readBinding, readInPinnedDirectory } from "../../toolhub/toolhubExecutors/pinnedReadBinding.js";
import type { GrepArgs, ScanResult } from "./grepScan.js";
import { withPinnedDirectory } from "./pinnedDirectory.js";
import type { SearchIo } from "./workspaceWalk.js";

const SKIP = new Set([".git", ".amc"]); // ponytail: no ignore files inside an attempt folder; add them if attempts grow repositories

interface HeldRoot { readonly path: string; readonly dev: string; readonly ino: string }
export interface HeldSearchJob { readonly kind: "grep" | "glob"; readonly args: Record<string, unknown>; readonly root: HeldRoot; readonly prefix: string }

const split = (rel: string): string[] => rel.split("/").filter((part) => part !== "" && part !== ".");

/** The file system view the scans use inside the held folder. */
function heldIo(root: HeldRoot, prefix: string): SearchIo {
  const rootIdentity = { dev: BigInt(root.dev), ino: BigInt(root.ino) };
  const inside = (chain: readonly string[], act: () => unknown) => withPinnedDirectory(root.path, chain, false, act, { rootIdentity, restore: false });
  const held = (display: string): string[] => {
    const parts = split(display), lead = split(prefix);
    if (lead.some((part, index) => parts[index] !== part)) throw new Error(`search path is outside the confined folder: ${display}`);
    return parts.slice(lead.length);
  };
  return {
    walk: (_workspace, limits) => {
      const files: string[] = [];
      const queue = [held(limits.path ?? prefix)];
      while (queue.length > 0) {
        const chain = queue.shift()!;
        let entries;
        try { entries = inside(chain, () => readdirSync(".", { withFileTypes: true })) as Dirent[]; }
        catch { continue; } // a folder that moved or vanished is not walked
        for (const entry of entries) {
          if (entry.isDirectory()) { if (!SKIP.has(entry.name)) queue.push([...chain, entry.name]); continue; }
          if (!entry.isFile()) continue; // links and other kinds are never followed
          if (files.length >= limits.maxFiles) return { files, truncated: true };
          files.push([...split(prefix), ...chain, entry.name].join("/"));
        }
      }
      return { files, truncated: false };
    },
    read: (_workspace, display, maxBytes, maxFileBytes = maxBytes) => {
      const path = join(root.path, ...held(display));
      try {
        const binding = readBinding(root, path);
        if (binding.identity === null) return null;
        const bytes = readInPinnedDirectory({ root, path, folders: binding.folders, identity: binding.identity, end: String(maxFileBytes + 1) });
        return bytes.length > maxFileBytes ? { bytes: Buffer.alloc(0), size: bytes.length, complete: false, links: 1 }
          : { bytes: bytes.subarray(0, maxBytes), size: bytes.length, complete: bytes.length <= maxBytes, links: 1 };
      } catch { return null; } // a file that changed or moved is skipped, never read from elsewhere
    },
    modified: (_workspace, paths) => new Map(paths.map((display) => {
      const parts = held(display), leaf = parts.pop()!;
      try { return [display, inside(parts, () => lstatSync(`./${leaf}`).mtimeMs) as number]; } catch { return [display, -1]; }
    }))
  };
}

/** In the pinned child: one confined glob or grep inside the held folder (src/toolhub/toolhubExecutors/pinnedRead.ts). */
export async function scanHeld(job: HeldSearchJob): Promise<ScanResult> {
  const { scanGrep } = await import("./grepScan.js");
  const { scanGlob } = await import("./grepWorker.js");
  const io = heldIo(job.root, job.prefix);
  try {
    return job.kind === "grep" ? scanGrep(".", job.args as unknown as GrepArgs, io) : scanGlob({ kind: "glob", workspace: ".", args: job.args as never }, io);
  } catch (error) { return { ok: false, output: `[amc: search failed: ${error instanceof Error ? error.message : String(error)}]` }; }
}
