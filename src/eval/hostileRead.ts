/**
 * HP-36 review: reading a file under a folder that someone else may control (the agent's attempt folder, a suite's
 * fixture folders), without following anything, with the containment check and the open being one operation.
 *
 * The folder chain is held, not re-resolved: `withPinnedDirectory` (src/tools/builtin/pinnedDirectory.ts, as the native
 * file tools use it) enters the root by identity and each folder below it by a relative name, refusing a folder that is
 * a link or was swapped (the process reports where it really is). The file is then opened by a plain relative name in
 * the folder already entered, with O_NOFOLLOW|O_NONBLOCK (a link or a named pipe never resolves or blocks), checked
 * with fstat (a regular file with exactly one link: a hard link could name a file outside the folder), size-checked
 * before any byte is read, and read completely through the descriptor (a short read is an error, never a smaller file).
 *
 * Names follow the platform: on POSIX only `/` separates parts, so a backslash is part of a file name; empty and `.`
 * parts are dropped (`./a`, `a//b` mean what they always meant); `..` is refused. The pin holds the process working
 * directory for one short synchronous read; it refuses on Windows and in worker threads (an error, never a fallback).
 */
import { closeSync, constants, fstatSync, lstatSync, openSync, readSync } from "node:fs";
import { withPinnedDirectory } from "../tools/builtin/pinnedDirectory.js";

export type HostileRead =
  | { readonly kind: "absent" }
  | { readonly kind: "error"; readonly reason: string; readonly detail: string }
  | { readonly kind: "ok"; readonly bytes: Buffer; readonly mode: number };

const refused = (reason: string, detail: string): HostileRead => ({ kind: "error", reason, detail });

/** The parts of a relative path as this platform spells it, or null when one climbs (`..`) or none is left. */
export function relativeParts(rel: string): string[] | null {
  const parts = rel.split(process.platform === "win32" ? /[\\/]/ : "/").filter((part) => part !== "" && part !== ".");
  return parts.length === 0 || parts.includes("..") || rel.startsWith("/") ? null : parts;
}

/** Inside the pinned folder: open the plain name without following, check it, read it completely. */
function readLeaf(name: string, maxBytes: number): HostileRead {
  let fd: number;
  try { fd = openSync(`./${name}`, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK); } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT") return { kind: "absent" };
    return code === "ELOOP" || code === "EMLINK" ? refused("link-not-followed", "the file is a symbolic link") : refused("unreadable", `the file could not be opened (${code ?? "error"})`);
  }
  try {
    const opened = fstatSync(fd);
    if (!opened.isFile()) return refused("not-a-plain-file", "not a regular file");
    if (opened.nlink !== 1) return refused("hard-link", `a file with ${opened.nlink} links is refused`);
    if (opened.size > maxBytes) return refused("too-large", `${opened.size} bytes, over the ${maxBytes}-byte limit`);
    const bytes = Buffer.alloc(opened.size);
    let read = 0;
    while (read < bytes.length) {
      const got = readSync(fd, bytes, read, bytes.length - read, read);
      if (got === 0) return refused("short-read", `the file ended after ${read} of ${bytes.length} bytes while it was read`);
      read += got;
    }
    return { kind: "ok", bytes, mode: opened.mode & 0o777 };
  } finally {
    closeSync(fd);
  }
}

function classify(error: unknown): HostileRead {
  const code = (error as NodeJS.ErrnoException).code;
  if (code === "ENOENT") return { kind: "absent" };
  if (code === "ERR_AMC_PIN_MOVED" || code === "ELOOP") return refused("link-not-followed", "a folder on the way is a link or was moved");
  if (code === "ENOTDIR") return refused("not-a-folder", "a part of the path on the way is not a folder");
  if (code === "ERR_AMC_PIN_REFUSED") return refused("pin-refused", "a folder cannot be held on this platform, so nothing is read");
  return refused("unreadable", `the file could not be read (${code ?? "error"})`);
}

/** One file under `root` read as hostile input; never throws for what the folder holds. `beforeStep` is for race tests. */
export function readHostileFile(root: string, rel: string, maxBytes: number, beforeStep?: (folder: string) => void): HostileRead {
  const parts = relativeParts(rel);
  if (parts === null) return refused("path-not-allowed", "the path is absolute, empty or climbs with '..'");
  const folders = parts.slice(0, -1);
  try {
    // A folder on the way that is absent means the file is absent; one that exists but is not a real folder is refused.
    let walked = root;
    for (const folder of folders) {
      walked = `${walked}/${folder}`;
      const stat = lstatOrNull(walked);
      if (stat === null) return { kind: "absent" };
      if (stat.isSymbolicLink()) return refused("link-not-followed", "a folder on the way is a symbolic link");
      if (!stat.isDirectory()) return refused("not-a-folder", "a part of the path on the way is not a folder");
    }
    // The authoritative walk: the held chain, then the open, in one operation.
    return withPinnedDirectory(root, folders, false, () => readLeaf(parts[parts.length - 1]!, maxBytes),
      beforeStep === undefined ? {} : { beforeStep: (_step, folder) => beforeStep(folder) });
  } catch (error) {
    return classify(error);
  }
}

function lstatOrNull(path: string) {
  try { return lstatSync(path); } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT" || (error as NodeJS.ErrnoException).code === "ENOTDIR") return null;
    throw error;
  }
}
