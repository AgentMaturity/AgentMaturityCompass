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
 * directory for one short synchronous read; where a folder cannot be held (Windows, worker threads) an attempt read is
 * an error, `platform-unsupported`, never a fallback. A restore of the working folder that fails aborts the caller
 * (ERR_AMC_PIN_RESTORE is rethrown, never one unreadable file).
 *
 * HP-36 third review: the suite's own files (the suite, its fixtures, labelled sets and signatures) are written by the
 * suite author, not the agent, and loading must work wherever base worked. `readSuiteFile` uses the held chain where it
 * is available and otherwise an unpinned no-follow read: every part checked with lstat, the file opened without
 * following a link where the platform can, and the opened file matched to the checked one by device and inode.
 */
import { closeSync, constants, fstatSync, lstatSync, openSync, readSync } from "node:fs";
import { join } from "node:path";
import { pinnedDirectoryRefusal, withPinnedDirectory } from "../tools/builtin/pinnedDirectory.js";

export interface HostileReadOptions {
  /** The root's device and inode as saved when it was made: the root entered must be that folder. */
  readonly rootIdentity?: { readonly dev: bigint; readonly ino: bigint };
  /** For race tests: runs right before each folder below the root is entered. */
  readonly beforeStep?: (folder: string) => void;
}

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

const NO_FOLLOW = (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);

/** Open `path` (relative to the pinned folder, or absolute) without following a link; null result means absent. */
function openNoFollow(path: string): number | HostileRead {
  try { return openSync(path, constants.O_RDONLY | NO_FOLLOW); } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT") return { kind: "absent" };
    return code === "ELOOP" || code === "EMLINK" ? refused("link-not-followed", "the file is a symbolic link") : refused("unreadable", `the file could not be opened (${code ?? "error"})`);
  }
}

/** Check an opened descriptor and read it completely; `expected` is the identity checked before the open, if any. */
function readOpened(fd: number, maxBytes: number, expected?: { dev: number; ino: number }): HostileRead {
  try {
    const opened = fstatSync(fd);
    if (expected !== undefined && (opened.dev !== expected.dev || opened.ino !== expected.ino)) return refused("link-not-followed", "the file changed between the check and the open");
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

/** Inside the pinned folder: open the plain name without following, check it, read it completely. */
function readLeaf(name: string, maxBytes: number): HostileRead {
  const fd = openNoFollow(`./${name}`);
  return typeof fd === "number" ? readOpened(fd, maxBytes) : fd;
}

function classify(error: unknown): HostileRead {
  const code = (error as NodeJS.ErrnoException).code;
  if (code === "ERR_AMC_PIN_RESTORE") throw error; // the process is in the wrong folder: abort, never one failed file
  if (code === "ENOENT") return { kind: "absent" };
  if (code === "ERR_AMC_PIN_MOVED" || code === "ELOOP") return refused("link-not-followed", "a folder on the way is a link or was moved");
  if (code === "ENOTDIR") return refused("not-a-folder", "a part of the path on the way is not a folder");
  if (code === "ERR_AMC_PIN_REFUSED") return refused("platform-unsupported", "a folder cannot be held on this platform or thread, so nothing is read");
  return refused("unreadable", `the file could not be read (${code ?? "error"})`);
}

/** The folders on the way checked with lstat: absent means the file is absent; a link or a non-folder is refused. */
function walkFolders(root: string, folders: readonly string[]): HostileRead | null {
  let walked = root;
  for (const folder of folders) {
    walked = join(walked, folder);
    const stat = lstatOrNull(walked);
    if (stat === null) return { kind: "absent" };
    if (stat.isSymbolicLink()) return refused("link-not-followed", "a folder on the way is a symbolic link");
    if (!stat.isDirectory()) return refused("not-a-folder", "a part of the path on the way is not a folder");
  }
  return null;
}

/** One file under `root` read as hostile input; never throws for what the folder holds (a failed restore aborts). */
export function readHostileFile(root: string, rel: string, maxBytes: number, opts: HostileReadOptions = {}): HostileRead {
  // HP-36 fourth review: no attempt path is classified (not even as absent) where a folder cannot be held, and absence
  // comes only from the held walk below: a missing folder on the way is ENOENT from entering it.
  if (pinnedDirectoryRefusal() !== null) return refused("platform-unsupported", "a folder cannot be held on this platform or thread, so nothing is read or called absent");
  const parts = relativeParts(rel);
  if (parts === null) return refused("path-not-allowed", "the path is absolute, empty or climbs with '..'");
  const folders = parts.slice(0, -1);
  try {
    // The authoritative walk: the held chain from the saved root identity, then the open, in one operation.
    const beforeStep = opts.beforeStep;
    return withPinnedDirectory(root, folders, false, () => readLeaf(parts[parts.length - 1]!, maxBytes), {
      ...(opts.rootIdentity === undefined ? {} : { rootIdentity: opts.rootIdentity }),
      ...(beforeStep === undefined ? {} : { beforeStep: (_step, folder) => beforeStep(folder) }) });
  } catch (error) {
    return classify(error);
  }
}

/** A suite author's file: held chain where available, else an unpinned no-follow read matched by identity. */
export function readSuiteFile(root: string, rel: string, maxBytes: number): HostileRead {
  if (pinnedDirectoryRefusal() === null) return readHostileFile(root, rel, maxBytes);
  const parts = relativeParts(rel);
  if (parts === null) return refused("path-not-allowed", "the path is absolute, empty or climbs with '..'");
  try {
    const early = walkFolders(root, parts.slice(0, -1));
    if (early !== null) return early;
    const path = join(root, ...parts);
    const checked = lstatOrNull(path);
    if (checked === null) return { kind: "absent" };
    if (checked.isSymbolicLink()) return refused("link-not-followed", "the file is a symbolic link");
    const fd = openNoFollow(path);
    return typeof fd === "number" ? readOpened(fd, maxBytes, { dev: checked.dev, ino: checked.ino }) : fd;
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
