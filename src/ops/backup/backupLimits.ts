import { lstatSync } from "node:fs";
import { dirname, join } from "node:path";
import { storeBusy } from "../../residency/deletionGate.js";
import type { TarArchiveLimits } from "../../security/safeTarArchive.js";

// Leave room for the extra byte used by boundedRead. Listings and JSON also have to fit a JS string.
const bytes = 2 ** 31 - 1;
export const backupLimits = {
  maxEntries: 1_000_000,
  maxCompressedBytes: bytes,
  maxEntryBytes: bytes,
  maxTotalBytes: bytes,
  maxPathBytes: 1024,
  maxListingBytes: 480 * 1024 * 1024
} satisfies TarArchiveLimits;

/** Large sizes as the guide says them (docs/BACKUPS.md), small ones to the byte. */
const amount = (size: number): string => size < 1e6 ? `${size} bytes` : size < 1e9 ? `${Math.ceil(size / 1e6)} MB` : `${Math.ceil(size / 1e8) / 10} GB`;
const most = (size: number): string => size < 1e6 ? amount(size) : `about ${size < 1e9 ? `${Math.floor(size / 1e6)} MB` : `${Math.round(size / 1e9)} GB`}`;

export class BackupSizeError extends Error {
  constructor(what: string, readonly size: number, limit: number, unit?: string) {
    const [needs, room] = unit ? [size, limit].map(count => `${count.toLocaleString("en-US")} ${unit}`) : [amount(size), most(limit)];
    super(`${what} needs ${needs}. The limit is ${room}. Run amc backup preview. Ask the owner to leave out unneeded folders in opsPolicy.backups.excludePaths.`);
  }
}

export class BackupReadError extends Error {
  constructor() { super("AMC could not read the whole copy. Try again with a new file."); }
}

/** AMC could not look: it may not read the file now, or time or memory ran out. That says nothing about the copy in it. */
export const couldNotLook = (error: unknown): boolean => error instanceof Error && ("code" in error || error.cause !== undefined);
export const COPY_NOT_READ = "AMC could not read the file just now. Check that you may read it, then try again.";

export const BACKUP_BUSY = "Others work in this folder now. Try again in a minute.";
export const SETUP_BUSY = "AMC is updating or using this folder. Wait for setup and other work to finish, then try again.";
export function backupBusy(error: unknown): boolean {
  return storeBusy(error) || (error instanceof Error && (error.message.startsWith("backup inputs changed") ||
    error.message === BACKUP_BUSY || error.message === SETUP_BUSY));
}

export function checkBackupBytes(size: number): void {
  if (size > backupLimits.maxCompressedBytes) throw new BackupSizeError("The packed copy", size, backupLimits.maxCompressedBytes);
}

/** Count the same root and parent directories tar writes. Give the page only known folder names. */
export function checkSelection(workspace: string, files: readonly string[], snapshots?: ReadonlyMap<string, { bytes: Buffer }>): void {
  const dirs = new Set(["."]);
  const totals = new Map<string, number>();
  let total = 0, listing = 256;
  for (const file of files) {
    const length = Buffer.byteLength(file) + 2;
    if (length > backupLimits.maxPathBytes) throw new BackupSizeError("A file name", length, backupLimits.maxPathBytes);
    listing += length + 256; // Allow for the verbose listing and signed file description.
    for (let dir = dirname(file); !dirs.has(dir); dir = dirname(dir)) {
      dirs.add(dir);
      listing += Buffer.byteLength(dir) + 256;
    }
    const size = snapshots?.get(file)?.bytes.length ?? lstatSync(join(workspace, file)).size;
    total += size;
    const folder = /^(?:\.amc\/(?:blobs|studio-native-tasks|transparency|backups|records)|\.amc|a4-projects|a4-releases)\//.exec(file)?.[0] ?? "the selected folders";
    totals.set(folder, (totals.get(folder) ?? 0) + size);
  }
  const entries = files.length + dirs.size;
  if (entries > backupLimits.maxEntries) throw new BackupSizeError("The selection", entries, backupLimits.maxEntries, "files and folders");
  if (listing > backupLimits.maxListingBytes) throw new BackupSizeError("The file list", listing, backupLimits.maxListingBytes);
  if (total > backupLimits.maxTotalBytes) {
    const largest = [...totals].sort((a, b) => b[1] - a[1])[0]!;
    throw new BackupSizeError(`The selection, mostly ${largest[0]} (${amount(largest[1])}),`, total, backupLimits.maxTotalBytes);
  }
}
