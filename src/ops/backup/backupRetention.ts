import { closeSync, constants, openSync, readSync } from "node:fs";

export function retainPossibleBackup(path: string): boolean {
  if (path.toLowerCase().endsWith(".amcbackup")) return true;
  try {
    const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const header = Buffer.alloc(2);
      // Archive output names are caller-selected. Leave gzip files to explicit disposition.
      return readSync(fd, header, 0, header.length, 0) === header.length && header[0] === 0x1f && header[1] === 0x8b;
    } finally { closeSync(fd); }
  } catch {
    return true;
  }
}
