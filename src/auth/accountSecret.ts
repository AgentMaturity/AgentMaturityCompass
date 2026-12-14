import { closeSync, constants, fstatSync, lstatSync, openSync, readSync } from "node:fs";
import { assertOwnerOnly, permissionsAreEnforced } from "../credentials/credentialsFilePermissions.js";

const MAX_SECRET_BYTES = 4096;
const fileHelp = "Use a regular private file you own with mode 0600, or use the terminal prompt.";

/** Check the descriptor actually read. A redirected regular file must pass the same checks as a named one. */
export function readAccountSecret(path: string, label = "password", firstOwnerPipe = false): string {
  const stdin = path === "/dev/stdin";
  if (!stdin && !lstatSync(path).isFile()) throw new Error(fileHelp);
  const fd = stdin ? 0 : openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  const bytes = Buffer.alloc(MAX_SECRET_BYTES + 1);
  try {
    const stats = fstatSync(fd);
    // macOS Studio passes a Keychain value on an anonymous pipe, never on the command line.
    if (!(firstOwnerPipe && stdin && (stats.isFIFO() || stats.isSocket()))) {
      const uid = process.geteuid?.() ?? process.getuid?.();
      if (!permissionsAreEnforced() || uid === undefined || stats.uid !== uid || stats.nlink !== 1 || !stats.isFile())
        throw new Error(fileHelp);
      try { assertOwnerOnly({ path, kind: "file", stats }); } catch { throw new Error(fileHelp); }
      if ((stats.mode & 0o7777) !== 0o600) throw new Error(fileHelp);
    }
    let count = 0;
    while (count < bytes.length) {
      const n = readSync(fd, bytes, count, bytes.length - count, null);
      if (!n) break;
      count += n;
    }
    if (count > MAX_SECRET_BYTES) throw new Error(`The ${label} file exceeds 4096 bytes.`);
    const value = new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(0, count)).trim();
    if (!value) throw new Error(`${label} file is empty`);
    if (value.includes("\0")) throw new Error(`Invalid ${label} file.`);
    return value;
  } finally {
    bytes.fill(0);
    if (!stdin) closeSync(fd);
  }
}
