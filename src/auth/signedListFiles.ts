/**
 * The signed list of accounts is two files, and a list that does not match its signature lets nobody in. So both new
 * files and a copy of the old list wait under other names first: a full disk or a missing right shows before anything
 * changes. Then `lastStep` runs, and only renames follow. When the signature cannot take its place, the old list goes back.
 * ponytail: a process killed between the two renames still leaves a list without its signature. A record that the next
 * start finishes would close that; add it when somebody meets it.
 */
import { randomBytes } from "node:crypto";
import { chmodSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { ensureDir } from "../utils/fs.js";

export function replaceSignedList(paths: { list: string; signature: string },
  next: { list: Buffer; signature: Buffer; previousList: Buffer | null }, lastStep?: () => void): void {
  const directory = dirname(paths.list), waiting: string[] = [];
  const stage = (data: Buffer): string => {
    const path = join(directory, `.${randomBytes(6).toString("hex")}.tmp`);
    waiting.push(path);
    writeFileSync(path, data, { mode: 0o600, flag: "wx", flush: true });
    chmodSync(path, 0o600);
    return path;
  };
  ensureDir(directory);
  try {
    const list = stage(next.list), signature = stage(next.signature), previous = next.previousList && stage(next.previousList);
    lastStep?.();
    renameSync(list, paths.list);
    try { renameSync(signature, paths.signature); }
    catch (error) {
      if (previous) renameSync(previous, paths.list); else rmSync(paths.list, { force: true });
      throw error;
    }
  } finally {
    for (const path of waiting) try { rmSync(path, { force: true }); } catch { /* A copy that stays behind changes nothing. */ }
  }
}
