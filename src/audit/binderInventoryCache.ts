import { gunzipSync } from "node:zlib";
import { caseLimit, readCaseTar, reviewedLayout } from "../trust/caseArchive.js";
import { realpathSync } from "node:fs";
import { readTarGzipFiles, type TarArchiveLimits } from "../security/safeTarArchive.js";
import { sha256Hex } from "../utils/hash.js";

type Files = ReturnType<typeof readTarGzipFiles>;
const cache = new Map<string, { files: Files | null; size: number; ordered?: boolean }>();
const budget = 32 * 1024 * 1024;
let used = 0;

const cacheKey = (workspace: string, digest: string) => JSON.stringify([1, realpathSync(workspace), digest]);

/** A system tar listing can end before the last bytes. Check the whole reviewed stream as the offline page does. */
export function orderedCaseArchive(bytes: Buffer, digest: string, inventoryWorkspace?: string): boolean {
  const entry = inventoryWorkspace ? cache.get(cacheKey(inventoryWorkspace, digest)) : undefined;
  if (entry?.ordered !== undefined) return entry.ordered;
  const { members, headers } = readCaseTar(gunzipSync(bytes, { maxOutputLength: caseLimit }));
  const ordered = reviewedLayout(members, headers);
  if (entry) entry.ordered = ordered;
  return ordered;
}

// Cache only decoding. Neither trust nor an earlier verification travels with a snapshot.
export function inventoryFiles(workspace: string, bytes: Buffer, limits: TarArchiveLimits): Files {
  const key = cacheKey(workspace, sha256Hex(bytes));
  let entry = cache.get(key);
  if (!entry) {
    let files: Files | null;
    try {
      files = readTarGzipFiles(bytes, "audit report", limits);
    } catch {
      files = null;
    }
    const size = files ? [...files].reduce((n, [path, file]) => n + file.bytes.length + path.length * 2 + 128, 0) : 0;
    entry = { files, size };
    if (size <= budget) {
      while (cache.size >= 128 || used + size > budget) {
        const oldest = cache.keys().next().value!;
        used -= cache.get(oldest)!.size;
        cache.delete(oldest);
      }
      cache.set(key, entry);
      used += size;
    }
  }
  if (!entry.files) throw new Error("Cannot read this case file.");
  return new Map([...entry.files].map(([path, file]) => [path, { ...file, bytes: Buffer.from(file.bytes) }]));
}
