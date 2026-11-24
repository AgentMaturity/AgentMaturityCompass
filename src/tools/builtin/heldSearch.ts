/**
 * HP-36 fifth review: `glob` and `grep` for a confined call (an eval attempt) walk INSIDE the held attempt folder.
 *
 * A dedicated child process (a worker thread cannot change its working folder) runs the ordinary scans with a held
 * file system view: every directory is listed from inside a chain entered by `withPinnedDirectory` (the saved root by
 * device and inode, each folder by name, a moved folder refused), entries that are links are never followed, and every
 * file is read by the ToolHub pinned reader (`readInPinnedDirectory`: folder identities checked at each step, the leaf
 * opened without following). Nothing is looked up by an absolute path under the attempt folder's name, so a folder put
 * at that name in between is never walked or read. Paths shown stay workspace-relative (`prefix` + the held path).
 */
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { lstatSync, readdirSync, readFileSync, realpathSync, writeFileSync, type Dirent } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { readBinding, readInPinnedDirectory } from "../../toolhub/toolhubExecutors/pinnedReadBinding.js";
import type { GrepArgs, ScanResult } from "./grepScan.js";
import { withPinnedDirectory } from "./pinnedDirectory.js";
import type { SearchIo } from "./workspaceWalk.js";

const HERE = fileURLToPath(import.meta.url);
const ENTRY = "--amc-held-search";
const SKIP = new Set([".git", ".amc"]); // ponytail: no ignore files inside an attempt folder; add them if attempts grow repositories

export interface HeldRoot { readonly path: string; readonly dev: string; readonly ino: string }
export interface HeldSearchJob { readonly kind: "grep" | "glob"; readonly args: Record<string, unknown>; readonly root: HeldRoot; readonly prefix: string }

const split = (rel: string): string[] => rel.split("/").filter((part) => part !== "" && part !== ".");

/** The file system view the scans use inside the held folder. */
export function heldIo(root: HeldRoot, prefix: string): SearchIo {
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

// The child: scan in the held folder, print the result as JSON with this job's id.
if (process.argv[2] === ENTRY && process.argv[1] && realpathSync(process.argv[1]) === realpathSync(HERE)) {
  const job = JSON.parse(readFileSync(0, "utf8")) as HeldSearchJob & { id: string };
  const { scanGrep } = await import("./grepScan.js");
  const { scanGlob } = await import("./grepWorker.js");
  const io = heldIo(job.root, job.prefix);
  let result: ScanResult;
  try {
    result = job.kind === "grep" ? scanGrep(".", job.args as unknown as GrepArgs, io) : scanGlob({ kind: "glob", workspace: ".", args: job.args as never }, io);
  } catch (error) { result = { ok: false, output: `[amc: search failed: ${error instanceof Error ? error.message : String(error)}]` }; }
  writeFileSync(1, JSON.stringify({ id: job.id, result }));
}

/** Runs one confined search in its own child; a failure is a refusal, never a widened search. */
export function runHeldSearch(job: HeldSearchJob, timeoutMs: number): ScanResult {
  const id = randomUUID();
  const args = HERE.endsWith(".ts") ? ["--import", pathToFileURL(join(dirname(HERE), "../../../node_modules/tsx/dist/loader.mjs")).href, HERE, ENTRY] : [HERE, ENTRY];
  const child = spawnSync(process.execPath, args, { cwd: job.root.path, env: {}, input: JSON.stringify({ ...job, id }), timeout: timeoutMs + 2_000,
    killSignal: "SIGKILL", maxBuffer: 16 * 1024 * 1024, windowsHide: true });
  let detail = child.error?.message ?? `exit ${String(child.status)}`;
  try {
    const parsed = JSON.parse(child.stdout.toString("utf8")) as { id: string; result: ScanResult };
    if (child.status === 0 && parsed.id === id) return parsed.result;
  } catch (error) { detail = `${detail}; unreadable answer (${error instanceof Error ? error.message : String(error)})`; }
  return { ok: false, output: `[amc: the confined search did not complete (${detail}); no results]` };
}
