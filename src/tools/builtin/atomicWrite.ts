import { randomUUID } from "node:crypto";
import { accessSync, closeSync, constants, fchmodSync, fstatSync, fsyncSync, linkSync, lstatSync, openSync, renameSync, statSync, unlinkSync, writeFileSync, type Stats } from "node:fs";
import { dirname, join } from "node:path";

/**
 * Replace a file so a reader sees the old bytes or the new bytes, never a mix.
 * With createOnly, publish the completed file by hard link so a late arrival is never replaced.
 * beforeCommit runs after staging, immediately before each publication attempt.
 *
 * The temp file sits in the target's own directory because `rename` is only
 * atomic within one filesystem (`EXDEV` otherwise). It is fsync'd before the
 * rename so a crash cannot leave the new name pointing at unwritten blocks, and
 * it takes the replaced file's mode, because the rename swaps in the temp
 * file's inode and `open`'s mode argument is masked by the umask.
 *
 * `rename` checks only the directory's permissions, so an existing target is
 * checked for write access first: a file the caller may not write (mode 0444,
 * or 0000) fails with EACCES, as an in-place write would, instead of being
 * silently replaced. The temp name leaves out the target's basename so a name
 * near the 255-byte limit stays writable.
 *
 * Callers pass a resolved path: renaming over a symlink replaces the link, not
 * the file it points to.
 */
export function writeFileAtomicSync(path: string, data: string | Buffer, opts?: { encoding?: BufferEncoding; createOnly?: boolean; beforeCommit?: () => void; mode?: number }): void {
  const directory = dirname(path);
  const temporary = join(directory, `.amc-tmp-${process.pid}-${randomUUID()}`);
  const existing = opts?.createOnly ? undefined : existingMode(path);
  if (existing !== undefined) accessSync(path, constants.W_OK);
  const mode = opts?.createOnly ? opts.mode : existing;
  let held: Stats | undefined;
  let renamed = false;
  try {
    const fd = openSync(temporary, "wx", mode === undefined ? 0o666 : 0o600);
    try {
      held = fstatSync(fd);
      if (mode !== undefined) fchmodSync(fd, mode);
      writeFileSync(fd, data, { encoding: opts?.encoding ?? "utf8" });
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    const staged = held;
    const beforePublish = () => {
      opts?.beforeCommit?.();
      const named = lstatSync(temporary);
      if (!named.isFile() || named.dev !== staged.dev || named.ino !== staged.ino || named.nlink !== 1) {
        throw Object.assign(new Error("the temporary file was replaced; nothing was changed"), { code: "ERR_AMC_TEMP_CHANGED" });
      }
    };
    if (opts?.createOnly) {
      beforePublish();
      linkSync(temporary, path);
    } else {
      renameWithRetry(temporary, path, beforePublish);
      renamed = true;
    }
  } finally {
    if (!renamed && held !== undefined) {
      try {
        const named = lstatSync(temporary);
        if (named.dev === held.dev && named.ino === held.ino) unlinkSync(temporary);
      } catch { /* Preserve the original failure or the successful publication. */ }
    }
  }
  syncDirectory(directory);
}

function existingMode(path: string): number | undefined {
  try {
    return statSync(path).mode & 0o7777;
  } catch {
    return undefined; // a new file takes the default mode, as writeFileSync would give it
  }
}

/** Windows refuses a rename over a file another process holds open with EPERM; that clears quickly. */
function renameWithRetry(from: string, to: string, beforeCommit?: () => void): void {
  for (let attempt = 0; ; attempt++) {
    beforeCommit?.();
    try {
      renameSync(from, to);
      return;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (process.platform !== "win32" || code !== "EPERM" || attempt >= 3) throw error;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
    }
  }
}

/**
 * Best effort: fsync the directory so the rename itself survives a crash.
 * The new contents are already in place, so a platform that cannot open or
 * sync a directory (Windows answers EISDIR or EPERM) must not turn a completed
 * write into a reported failure.
 */
function syncDirectory(directory: string): void {
  let fd: number | undefined;
  try {
    fd = openSync(directory, "r");
    fsyncSync(fd);
  } catch {
    /* not supported here; the file write itself succeeded */
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}
