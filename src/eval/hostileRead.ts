/**
 * HP-36 review: reading a file under a folder that someone else may control (the agent's attempt folder, a suite's
 * fixture folders), without following anything. The root is taken by its real path; every folder on the way is checked
 * with lstat (a symbolic link anywhere is refused); the file is opened with O_NOFOLLOW|O_NONBLOCK (a named pipe never
 * blocks), checked with fstat (a regular file with exactly one link: a hard link could name a file outside the folder),
 * compared with the path's lstat (a swap between check and open is refused), size-checked before any byte is read, and
 * read through the descriptor. Names are any segment other than "", "." and ".." (spaces and non-ASCII letters are fine);
 * the suite schema already refuses climbing paths.
 */
import { closeSync, constants, fstatSync, lstatSync, openSync, readSync, realpathSync, type Stats } from "node:fs";
import { join } from "node:path";

export type HostileRead =
  | { readonly kind: "absent" }
  | { readonly kind: "error"; readonly reason: string; readonly detail: string }
  | { readonly kind: "ok"; readonly bytes: Buffer; readonly mode: number };

const refused = (reason: string, detail: string): HostileRead => ({ kind: "error", reason, detail });

function lstatOrNull(path: string): Stats | null {
  try { return lstatSync(path); } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT" || (error as NodeJS.ErrnoException).code === "ENOTDIR") return null;
    throw error;
  }
}

/** The segments of a relative path, or null when one is empty, `.` or `..`. */
function segments(rel: string): string[] | null {
  const parts = rel.split(/[\\/]/);
  return parts.length === 0 || parts.some((part) => part === "" || part === "." || part === "..") ? null : parts;
}

function walkFolders(root: string, parts: readonly string[]): { dir: string } | HostileRead {
  let dir = root;
  for (const part of parts) {
    dir = join(dir, part);
    const stat = lstatOrNull(dir);
    if (stat === null) return { kind: "absent" };
    if (stat.isSymbolicLink()) return refused("link-not-followed", "a folder on the way is a symbolic link");
    if (!stat.isDirectory()) return refused("not-a-folder", "a part of the path on the way is not a folder");
  }
  return { dir };
}

function readOpened(path: string, maxBytes: number): HostileRead {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const opened = fstatSync(fd);
    if (!opened.isFile()) return refused("not-a-plain-file", "not a regular file");
    if (opened.nlink !== 1) return refused("hard-link", `a file with ${opened.nlink} links is refused`);
    const now = lstatOrNull(path);
    if (now === null || now.dev !== opened.dev || now.ino !== opened.ino) return refused("changed-while-read", "the file changed while it was opened");
    if (opened.size > maxBytes) return refused("too-large", `${opened.size} bytes, over the ${maxBytes}-byte limit`);
    const bytes = Buffer.alloc(opened.size);
    const read = readSync(fd, bytes, 0, bytes.length, 0);
    return { kind: "ok", bytes: bytes.subarray(0, read), mode: opened.mode & 0o777 };
  } finally {
    closeSync(fd);
  }
}

/** One file under `root` read as hostile input; never throws for what the folder holds. */
export function readHostileFile(root: string, rel: string, maxBytes: number): HostileRead {
  const parts = segments(rel);
  if (parts === null) return refused("path-not-allowed", "the path has an empty, '.' or '..' part");
  try {
    const walked = walkFolders(realpathSync(root), parts.slice(0, -1));
    if ("kind" in walked) return walked;
    const path = join(walked.dir, parts[parts.length - 1]!);
    const stat = lstatOrNull(path);
    if (stat === null) return { kind: "absent" };
    if (stat.isSymbolicLink()) return refused("link-not-followed", "the file is a symbolic link");
    if (!stat.isFile()) return refused("not-a-plain-file", "not a regular file");
    if (stat.size > maxBytes) return refused("too-large", `${stat.size} bytes, over the ${maxBytes}-byte limit`);
    return readOpened(path, maxBytes);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    return refused(code === "ELOOP" ? "link-not-followed" : "unreadable", `the file could not be read (${code ?? "error"})`);
  }
}
