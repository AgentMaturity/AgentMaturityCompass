/**
 * Contained file access for key, history, revocation and anti-rollback files (P1-08). A path is a trusted root plus a
 * relative path of plain name segments. Every component below the root must be a real directory (lstat, never
 * followed); a missing directory is created one level at a time and checked again after mkdir. The final component must
 * be a regular file with a single link: it is opened with O_NOFOLLOW (new files O_CREAT|O_EXCL), checked with fstat,
 * and its dev/ino compared with an lstat of the path, and the directory chain is checked again after the open. Writes go
 * to a temporary file opened O_EXCL|O_NOFOLLOW in the same verified directory, fsynced, then renamed over the name; an
 * existing path is never written through. Node has no openat: a directory swapped and swapped back between that second
 * check and the read is beyond what this can observe, but a lasting swap is refused.
 */
import { randomBytes } from "node:crypto";
import {
  closeSync, constants, fchmodSync, fstatSync, fsyncSync, linkSync, lstatSync, mkdirSync, openSync, readdirSync, renameSync, unlinkSync, writeSync,
  type Stats
} from "node:fs";
import { isAbsolute, join, relative, sep } from "node:path";
import { isRecordName } from "./pathSafety.js";
import { boundedRead } from "./boundedRead.js";
import { noteCheckPassWrite, statIdentityInPass } from "./checkPass.js";

const SEGMENT = /^(?!\.{1,2}$)[A-Za-z0-9._-]{1,255}$/;

/** A path made of plain name segments joined by "/": no globs, no "." or "..", not absolute, not empty. */
export const isPlainRelativePath = (rel: string): boolean => rel.length > 0 && rel.length <= 4096 && rel.split("/").every(part => SEGMENT.test(part));

function codeOf(error: unknown): string | undefined {
  return (error as NodeJS.ErrnoException | null)?.code;
}

function lstatOrNull(path: string): Stats | null {
  try {
    return lstatSync(path);
  } catch (error) {
    if (codeOf(error) === "ENOENT") return null;
    throw error;
  }
}

function segmentsOf(rel: string): string[] {
  const parts = rel.split("/");
  if (rel.length === 0 || parts.some(part => !SEGMENT.test(part))) throw new Error(`unsafe path ${JSON.stringify(rel)}: only plain name segments joined by "/"`);
  return parts;
}

/** Walks the directories of `rel` below `root`; returns the directory path, or null when one is missing and not created. */
function directoryChain(root: string, parts: readonly string[], create: boolean): string | null {
  let current = root;
  for (const part of parts) {
    current = join(current, part);
    let stat = lstatOrNull(current);
    if (stat === null) {
      if (!create) return null;
      try { mkdirSync(current, { mode: 0o700 }); } catch (error) { if (codeOf(error) !== "EEXIST") throw error; }
      stat = lstatSync(current);
    }
    if (stat.isSymbolicLink()) throw new Error(`${current} is a symlink; refusing to follow it`);
    if (!stat.isDirectory()) throw new Error(`${current} is not a directory`);
  }
  return current;
}

/** An atomic replace (a rename over the file) landed while it was read: the inode read is no longer the path's. */
class ReplacedWhileRead extends Error {}

function checkedFile(path: string, stat: Stats): void {
  if (stat.isSymbolicLink()) throw new Error(`${path} is a symlink; refusing to follow it`);
  if (!stat.isFile()) throw new Error(`${path} is not a regular file`);
  if (stat.nlink === 0) throw new ReplacedWhileRead(`${path} was replaced while it was read`);
  if (stat.nlink !== 1) throw new Error(`${path} has a link count of ${stat.nlink}; refusing a hard link`);
}

/** Validate just the final name after checking its directory chain. */
export function assertRegularFileIfPresent(path: string): void {
  const stat = lstatOrNull(path);
  if (stat) checkedFile(path, stat);
}

const REPLACE_RETRIES = 3;
const pause = (ms: number): void => { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); };

/** The absolute path of `rel` under `root` and its lstat (null when absent), after every check above. */
function resolveContained(root: string, rel: string, create: boolean): { path: string; dir: string | null; parts: string[]; stat: Stats | null } {
  const parts = segmentsOf(rel);
  const dir = directoryChain(root, parts.slice(0, -1), create);
  const path = join(root, ...parts);
  const stat = dir === null ? null : lstatOrNull(path);
  if (stat !== null) checkedFile(path, stat);
  return { path, dir, parts, stat };
}

/** Whether a contained regular file exists; a symlink, special file or hard link in its place throws. */
export function containedExists(root: string, rel: string): boolean {
  return resolveContained(root, rel, false).stat !== null;
}

/**
 * The contained file's bytes, or null when it does not exist. A concurrent atomic replace (fix3 P-2: Studio and the CLI
 * sharing AMC_HOME) shows the old inode unlinked (link count 0) or a new inode at the path; the read is retried on the
 * path up to three times, 5 ms apart, and still refused after that. A hard link (count above 1) is always refused.
 */
export function readContainedOrNull(root: string, rel: string, maxBytes: number): Buffer | null {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return readContainedOnce(root, rel, maxBytes);
    } catch (error) {
      if (!(error instanceof ReplacedWhileRead) || attempt >= REPLACE_RETRIES) throw error;
      pause(5);
    }
  }
}

function readContainedOnce(root: string, rel: string, maxBytes: number): Buffer | null {
  return readContainedStream(root, rel, (fd, opened, path) => {
    if (opened.size > maxBytes) throw new Error(`${path} exceeds ${maxBytes} bytes`);
    return boundedRead(fd, maxBytes);
  });
}

/** Visit a contained file on a verified descriptor, with its size at open. */
export function readContainedStream<T>(root: string, rel: string, read: (fd: number, opened: Stats, path: string) => T): T | null {
  const { path, parts, stat } = resolveContained(root, rel, false);
  if (stat === null) return null;
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const opened = fstatSync(fd);
    checkedFile(path, opened);
    const now = lstatOrNull(path);
    if (now === null || now.dev !== opened.dev || now.ino !== opened.ino) throw new ReplacedWhileRead(`${path} changed while it was opened`);
    directoryChain(root, parts.slice(0, -1), false);
    return read(fd, opened, path);
  } finally {
    closeSync(fd);
  }
}

export function readContained(root: string, rel: string, maxBytes: number): Buffer {
  const bytes = readContainedOrNull(root, rel, maxBytes);
  if (bytes === null) throw Object.assign(new Error(`${join(root, rel)} does not exist`), { code: "ENOENT" });
  return bytes;
}

/** Atomically replaces (or creates) the contained file through a fresh O_EXCL temporary in the same directory. */
export function writeContained(root: string, rel: string, data: string | Buffer, mode: number, publication: "create" | "replace" = "replace"): void {
  noteCheckPassWrite();
  const { path, dir, parts } = resolveContained(root, rel, true);
  const temporary = join(dir!, `.${randomBytes(8).toString("hex")}.tmp`);
  let renamed = false;
  const fd = openSync(temporary, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, mode);
  try {
    try {
      fchmodSync(fd, mode);
      const bytes = Buffer.isBuffer(data) ? data : Buffer.from(data, "utf8");
      for (let written = 0; written < bytes.length;) {
        const count = writeSync(fd, bytes, written, bytes.length - written);
        if (count === 0) throw new Error(`${path}: write made no progress`);
        written += count;
      }
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    directoryChain(root, parts.slice(0, -1), false);
    // Immutable records become visible only after all bytes are durable. Never replace a concurrent publisher.
    if (publication === "create") linkSync(temporary, path);
    else { renameSync(temporary, path); renamed = true; }
  } finally {
    if (!renamed) try { unlinkSync(temporary); } catch { /* never mask a failed publication */ }
  }
}

/** Renames one contained regular file to another contained name (an existing regular file there is replaced). */
export function renameContained(root: string, fromRel: string, toRel: string): void {
  noteCheckPassWrite();
  const from = resolveContained(root, fromRel, false);
  if (from.stat === null) throw Object.assign(new Error(`${from.path} does not exist`), { code: "ENOENT" });
  const to = resolveContained(root, toRel, true);
  renameSync(from.path, to.path);
}

/** Removes a contained regular file when it exists. */
export function removeContained(root: string, rel: string): void {
  noteCheckPassWrite();
  const { path, stat } = resolveContained(root, rel, false);
  if (stat !== null) unlinkSync(path);
}

/** Check record directories that permit human-readable names, without relaxing the plain-file APIs. */
export function recordDirectory(root: string, dir: string, create = false): string | null {
  const rel = relative(root, dir);
  const parts = rel.split(sep);
  if (isAbsolute(rel) || !parts.every(isRecordName)) throw new Error("Invalid record directory");
  return directoryChain(root, parts, create);
}

/** Makes sure a contained directory exists as a real directory. Returns its path. */
export function ensureContainedDir(root: string, rel: string): string {
  return directoryChain(root, segmentsOf(rel), true)!;
}

/** The names in a contained directory, or [] when it does not exist. */
export function listContainedDir(root: string, rel: string): string[] {
  const dir = directoryChain(root, segmentsOf(rel), false);
  return dir === null ? [] : readdirSync(dir);
}

/**
 * A stamp of the files' identities (device, inode, size, ctime; "-" when absent) for memoizing a verified read. An atomic
 * write replaces the inode, and any in-place write changes ctime, which (unlike mtime) cannot be set back by utimes.
 */
export function statStamp(paths: readonly string[]): string {
  return paths.map(statIdentityInPass).join("|");
}
