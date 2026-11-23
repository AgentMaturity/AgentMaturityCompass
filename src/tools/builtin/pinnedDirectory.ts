/**
 * Act on the files of one folder so that swapping any folder on its path afterwards (a folder replaced by a link, by
 * another process) cannot redirect the act. Node has no openat, so the process working directory is the folder
 * handle: the root is entered and checked by identity (device and inode), then each folder is entered from the one
 * before by a relative name, and the first process.cwd() after each chdir (Node caches it until the next chdir) must be
 * the root as the process itself reports it, joined with the folder names. getcwd reports the real location of the folder the
 * process is in, never a link, so a link swapped in on the way is refused. From then on every system call names the
 * file relative to ".", with no slash, so it resolves in the folder already entered, whatever its path leads to now.
 * The pin holds the folder that was at the expected place when it was checked: if that folder itself is moved later,
 * the act follows it, as it would with openat.
 *
 * Hazard: the working directory belongs to the whole process. While a folder is pinned, every relative path anywhere
 * in the process resolves against it: worker threads share it (they cannot chdir, but they read it), and asynchronous
 * fs calls already queued on the libuv thread pool resolve their relative paths when they run. So this is only for
 * short synchronous sections in a process with no concurrent relative-path work; do anything slow before pinning.
 * Pinning refuses in a worker thread (process.chdir is not available there) and on Windows, where neither what
 * process.cwd() reports after entering through a link nor O_NOFOLLOW has been checked, so rewind does not run there.
 * The previous working directory is restored after the act, also when it throws, and checked to be the same again.
 * The native file tools use this from a short-lived helper process of their own (./pinnedWriteHelper.ts), so the
 * process-wide hazard above never reaches the agent loop.
 *
 * Errors carry a code: ERR_AMC_PIN_MOVED (a folder on the way is not the one expected), ERR_AMC_PIN_NAME (not a plain
 * name), ERR_AMC_NON_REGULAR_FILE, ERR_AMC_TEMP_CHANGED (a replace's temp name no longer names the file it made),
 * ERR_AMC_PIN_REFUSED (cannot pin in this process), ERR_AMC_PIN_RESTORE (see below).
 */
import { randomUUID } from "node:crypto";
import { accessSync, closeSync, constants, fchmodSync, fstatSync, fsyncSync, lstatSync, mkdirSync, openSync, renameSync, statSync, unlinkSync, writeFileSync, type Stats } from "node:fs";
import { join } from "node:path";
import { isMainThread } from "node:worker_threads";

const CREATE_NEW = constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW;

interface WriteOptions {
  readonly createOnly: boolean;
  readonly mode?: number;
  readonly beforeCommit: () => void;
  /** A replace only: runs right before the temp file is created. */
  readonly beforeStage?: () => void;
  /** A replace only: the temp file's plain name (default `.amc-tmp-<pid>-<uuid>`), so a caller can find it again. */
  readonly temporary?: string;
}

interface PinOptions {
  /** The root's device and inode (a bigint stat) as the caller checked them; the root entered must be that folder. */
  readonly rootIdentity?: { readonly dev: bigint; readonly ino: bigint };
  /** false leaves the working folder where the act left it: only for a throwaway helper process. */
  readonly restore?: boolean;
  /** Runs right before each folder below the root is made or entered. */
  readonly beforeStep?: (step: "mkdir" | "enter", folder: string) => void;
}

const failure = (code: string, message: string): Error => Object.assign(new Error(message), { code });

export interface PinnedDirectory {
  /**
   * Write a file in the pinned folder: create-only (O_EXCL, never through a link) or a replace by a temp file and a
   * rename. `mode` is set on the new inode; a replace without one keeps the replaced file's mode. beforeCommit runs
   * right before the create or the rename.
   */
  write(name: string, data: Buffer, opts: WriteOptions): void;
  /** Remove a regular file in the pinned folder; beforeCommit runs right before the unlink. */
  remove(name: string, beforeCommit: () => void): void;
}

/** Why a folder cannot be pinned in this process, or null when it can. The parameters are for tests. */
export function pinnedDirectoryRefusal(platform: NodeJS.Platform = process.platform, mainThread: boolean = isMainThread): string | null {
  if (!mainThread) return "a folder cannot be pinned from a worker thread";
  if (platform === "win32") return "a folder cannot be pinned on Windows";
  return null;
}

/** A plain name in the pinned folder, as a path relative to it. */
function own(name: string): string {
  if (name === "" || name === "." || name === ".." || name.includes("/") || name.includes("\0")) throw failure("ERR_AMC_PIN_NAME", `not a plain file or folder name: ${name}`);
  return `./${name}`;
}

/**
 * Enter the root and return how the process reports it. Checked by identity, not spelling: realpath can keep a
 * spelling (/System/Volumes/Data/private/tmp/...) that getcwd reports differently (/private/tmp/...).
 */
function enterRoot(root: string, identity: PinOptions["rootIdentity"]): string {
  const expected = identity ?? statSync(root, { bigint: true });
  process.chdir(root);
  const here = statSync(".", { bigint: true });
  if (!here.isDirectory() || here.dev !== expected.dev || here.ino !== expected.ino) throw failure("ERR_AMC_PIN_MOVED", `the folder ${root} changed location; nothing was changed there`);
  return process.cwd();
}

function enter(to: string, expected: string): void {
  process.chdir(to);
  if (process.cwd() !== expected) throw failure("ERR_AMC_PIN_MOVED", `the folder ${expected} changed location; nothing was changed there`);
}

/**
 * Pin `root` (the workspace root, trusted as given: a link in its own path is followed once, on entry), then each of `folders` below it in turn (made when missing and `create` is
 * set), and run `act` there. The working directory is the caller's again when this returns or throws; a restore that
 * fails throws an error with code ERR_AMC_PIN_RESTORE, which a caller must not treat as one failed file.
 */
export function withPinnedDirectory<T>(root: string, folders: readonly string[], create: boolean, act: (dir: PinnedDirectory) => T, opts: PinOptions = {}): T {
  const refusal = pinnedDirectoryRefusal();
  if (refusal !== null) throw failure("ERR_AMC_PIN_REFUSED", `${refusal}; nothing was changed`);
  const previous = process.cwd();
  // Restored after both outcomes; a restore failure wins over the act's own error (the process is in the wrong folder).
  let outcome: { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: unknown };
  try {
    let expected = enterRoot(root, opts.rootIdentity);
    for (const folder of folders) {
      const name = own(folder);
      expected = join(expected, folder);
      if (create && lstatSync(name, { throwIfNoEntry: false }) === undefined) { opts.beforeStep?.("mkdir", folder); mkdirSync(name); }
      opts.beforeStep?.("enter", folder);
      enter(name, expected);
    }
    outcome = { ok: true, value: act({ write, remove }) };
  } catch (error) { outcome = { ok: false, error }; }
  if (opts.restore === false) {
    if (!outcome.ok) throw outcome.error;
    return outcome.value;
  }
  let lost: string | null = null;
  try { process.chdir(previous); if (process.cwd() !== previous) lost = `it now leads to ${process.cwd()}`; }
  catch (error) { lost = error instanceof Error ? error.message : String(error); }
  if (lost !== null) throw Object.assign(new Error(`the working folder ${previous} could not be restored (${lost})`), { code: "ERR_AMC_PIN_RESTORE" });
  if (!outcome.ok) throw outcome.error;
  return outcome.value;
}

/** Set the mode, write all bytes and flush them, on a descriptor this module opened. */
function fill(fd: number, data: Buffer, mode: number | undefined): void {
  if (mode !== undefined) fchmodSync(fd, mode);
  writeFileSync(fd, data);
  fsyncSync(fd);
}

function write(name: string, data: Buffer, opts: WriteOptions): void {
  const target = own(name);
  if (opts.createOnly) {
    opts.beforeCommit();
    const fd = openSync(target, CREATE_NEW, 0o666);
    try { fill(fd, data, opts.mode); }
    catch (error) {
      // Remove only the inode this call created, never a replacement another writer published meanwhile.
      try {
        const created = fstatSync(fd), now = lstatSync(target, { throwIfNoEntry: false });
        if (now?.dev === created.dev && now.ino === created.ino) unlinkSync(target);
      } catch { /* keep the write error when cleanup cannot be proved safe */ }
      throw error;
    } finally { closeSync(fd); }
  } else {
    const existing = lstatSync(target);
    if (!existing.isFile()) throw failure("ERR_AMC_NON_REGULAR_FILE", `not a regular file: ${name}`);
    // rename checks only the folder's permissions, so a file the caller may not write is refused as a write would be.
    accessSync(target, constants.W_OK);
    const temporary = opts.temporary === undefined ? `./.amc-tmp-${process.pid}-${randomUUID()}` : own(opts.temporary);
    let renamed = false;
    let held: Stats | undefined;
    try {
      opts.beforeStage?.();
      const fd = openSync(temporary, CREATE_NEW, 0o600);
      try {
        held = fstatSync(fd);
        fill(fd, data, opts.mode ?? existing.mode & 0o7777);
        opts.beforeCommit();
        // The temp name must still be the regular file this call made (one link, same inode as the descriptor held):
        // a name swapped for a link or another file is refused, so the rename never installs something else.
        const named = lstatSync(temporary);
        if (!named.isFile() || named.dev !== held.dev || named.ino !== held.ino || named.nlink !== 1) {
          throw failure("ERR_AMC_TEMP_CHANGED", "the temporary file was replaced; nothing was changed");
        }
        renameSync(temporary, target);
        renamed = true;
      } finally { closeSync(fd); }
    } finally {
      // Remove only the inode this call created, never whatever another process put under its name.
      if (!renamed && held !== undefined) {
        try { const now = lstatSync(temporary); if (now.dev === held.dev && now.ino === held.ino) unlinkSync(temporary); } catch { /* already gone */ }
      }
    }
  }
  syncFolder();
}

function remove(name: string, beforeCommit: () => void): void {
  const target = own(name);
  if (!lstatSync(target).isFile()) throw failure("ERR_AMC_NON_REGULAR_FILE", `not a regular file: ${name}`);
  beforeCommit();
  unlinkSync(target);
}

/** Best effort: flush the pinned folder so the new name survives a crash; the file itself is already written. */
function syncFolder(): void {
  let fd: number | undefined;
  try { fd = openSync(".", "r"); fsyncSync(fd); }
  catch { /* not supported here */ }
  finally { if (fd !== undefined) closeSync(fd); }
}
