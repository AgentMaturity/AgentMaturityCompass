import { createHash } from "node:crypto";
import { closeSync, constants, fstatSync, lstatSync, openSync, readSync, realpathSync, type Stats } from "node:fs";
import { resolve } from "node:path";

const READ_CHUNK_BYTES = 64 * 1024;

function nonRegular(path: string, code = "ERR_AMC_NON_REGULAR_FILE"): Error {
  return Object.assign(new Error(`"${path}" is not a regular file; refusing filesystem access`), { code });
}

/** Inspect existence without reading contents; only ENOENT means absent. */
export function regularFileStat(path: string, directoryCode?: string): Stats | null {
  let status: Stats;
  try {
    status = lstatSync(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
  if (!status.isFile()) throw nonRegular(path, status.isDirectory() ? directoryCode : undefined);
  return status;
}

/** Visit the requested prefix of a regular file using a checked, nonblocking descriptor. */
function visitRegularFile(path: string, end: number, consume: (chunk: Buffer) => void, identity?: string | null): number {
  const expected = resolve(path);
  const before = lstatSync(path, { bigint: true });
  if (!before.isFile()) throw nonRegular(path, identity !== undefined && before.isDirectory() ? "EISDIR" : undefined);
  const changedPath = () => Object.assign(new Error(`"${path}" changed location while being opened — read it again, then retry`), { code: "ESTALE" });
  // Tool callers pass the canonical workspace path. Recheck before opening so
  // replacing an ancestor with a symlink cannot redirect it outside that bound.
  if (realpathSync(path) !== expected) throw changedPath();
  // O_NONBLOCK prevents a FIFO swapped in after lstat from hanging open; fstat
  // then checks what was actually opened. O_NOFOLLOW refuses a swapped symlink.
  const descriptor = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW);
  try {
    const status = fstatSync(descriptor, { bigint: true });
    if (!status.isFile()) throw nonRegular(path, identity !== undefined && status.isDirectory() ? "EISDIR" : undefined);
    if (status.dev !== before.dev || status.ino !== before.ino || realpathSync(path) !== expected ||
      (identity !== undefined && identity !== `${status.dev}:${status.ino}`)) {
      throw changedPath();
    }
    // Match Buffer.subarray(0, end), including negative end offsets and NaN.
    const offset = Math.trunc(end) || 0;
    const size = Number(status.size);
    const length = offset < 0 ? Math.max(size + offset, 0) : Math.min(offset, size);
    const buffer = Buffer.allocUnsafe(Math.min(length, READ_CHUNK_BYTES));
    let bytes = 0;
    // Bound the pass to the opened size, so another writer cannot extend it forever.
    while (bytes < length) {
      const count = readSync(descriptor, buffer, 0, Math.min(buffer.length, length - bytes), bytes);
      if (count === 0) break;
      consume(buffer.subarray(0, count));
      bytes += count;
    }
    const after = fstatSync(descriptor, { bigint: true });
    if (bytes !== length || after.size !== status.size || after.mtimeNs !== status.mtimeNs || after.ctimeNs !== status.ctimeNs) {
      throw Object.assign(new Error(`"${path}" changed while being read — read it again, then retry`), { code: "ESTALE" });
    }
    return bytes;
  } finally {
    closeSync(descriptor);
  }
}

/** Hash the whole file, optionally consuming each borrowed chunk before it is reused. */
export function scanRegularFile(path: string, consume?: (chunk: Buffer) => void, identity?: string | null, end = Infinity): { readonly digest: string; readonly bytes: number } {
  const digest = createHash("sha256");
  const bytes = visitRegularFile(path, end, chunk => { digest.update(chunk); consume?.(chunk); }, identity);
  return { digest: digest.digest("hex"), bytes };
}

/** Read the whole regular file by default, or only its prefix through the specified end offset. */
export function readRegularFile(path: string, end = Infinity, identity?: string | null): Buffer {
  const chunks: Buffer[] = [];
  const bytes = visitRegularFile(path, end, chunk => chunks.push(Buffer.from(chunk)), identity);
  return Buffer.concat(chunks, bytes);
}
