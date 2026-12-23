import { realpathSync } from "node:fs";
import { readTarGzipFiles, type TarArchiveLimits } from "../security/safeTarArchive.js";
import { sha256Hex } from "../utils/hash.js";

type Files = ReturnType<typeof readTarGzipFiles>;
const cache = new Map<string, { files: Files | null; size: number }>();
const budget = 32 * 1024 * 1024;
let used = 0;

// Cache only decoding. Neither trust nor an earlier verification travels with a snapshot.
export function inventoryFiles(workspace: string, bytes: Buffer, limits: TarArchiveLimits): Files {
  const key = JSON.stringify([1, realpathSync(workspace), sha256Hex(bytes)]);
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
