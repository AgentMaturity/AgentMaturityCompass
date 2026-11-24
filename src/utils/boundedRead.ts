import { closeSync, constants, fstatSync, openSync, readSync } from "node:fs";

/** Reads the whole regular file open on `fd`, of at most `limit` bytes; throws if it grows or shrinks while read. */
export function boundedRead(fd: number, limit: number): Buffer {
  const before = fstatSync(fd);
  if (!before.isFile() || before.size > limit) throw new Error("Evidence input must be a bounded regular file");
  const buffer = Buffer.alloc(before.size + 1);
  let count = 0;
  while (count < buffer.length) {
    const read = readSync(fd, buffer, count, buffer.length - count, null);
    if (read === 0) break;
    count += read;
  }
  if (count !== before.size || fstatSync(fd).size !== before.size)
    throw new Error("Evidence input changed while being read");
  return buffer.subarray(0, count);
}

/** Opens `path` once without following a link and reads it with {@link boundedRead}: one handle, at most `limit` bytes. */
export function readFileBounded(path: string, limit: number): Buffer {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try { return boundedRead(fd, limit); } finally { closeSync(fd); }
}
