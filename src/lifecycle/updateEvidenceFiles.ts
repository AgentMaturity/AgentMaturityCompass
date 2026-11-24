import { lstatSync, opendirSync } from "node:fs";
import { join } from "node:path";
import { loadBlobPlaintext, maybeBlobIdFromPayloadPath, withContainedBlobReads } from "../storage/blobs/blobStore.js";
import { readContainedStream } from "../utils/containedFs.js";

export function checkLocalBlobKeyPath(workspace: string): void {
  // The shared loader may open this file for version-zero blobs.
  readContainedStream(workspace, ".amc/blobs/unvaulted.key", (_fd, stat) => {
    if (stat.size > 128) throw new Error("Unvaulted blob key exceeds its read bound");
  });
}

/** Read the payload through the shared bounded blob loader. */
export function readEvidenceBlob(workspace: string, payloadPath: string, maxBytes: number): { bytes: Buffer; payloadSha256: string } {
  const path = payloadPath.replaceAll("\\", "/");
  if (maybeBlobIdFromPayloadPath(path) !== null) checkLocalBlobKeyPath(workspace);
  return withContainedBlobReads(maxBytes, () => loadBlobPlaintext(workspace, path));
}

/** Limit an approval inventory before materializing filesystem entries. */
export function listApprovalEvidenceFiles(workspace: string, relativePath: string, maxEntries: number): string[] {
  const parts = relativePath.split("/");
  if (parts.some(part => !/^(?!\.{1,2}$)[A-Za-z0-9._-]{1,255}$/.test(part))) throw new Error("Unsafe approval inventory path");
  let path = workspace;
  for (const part of parts) {
    path = join(path, part);
    const stat = lstatSync(path, { throwIfNoEntry: false });
    if (!stat) return [];
    if (!stat.isDirectory()) throw new Error("The approval inventory is not a contained directory");
  }

  const directory = opendirSync(path);
  const files: string[] = [];
  try {
    for (let entry = directory.readSync(); entry !== null; entry = directory.readSync()) {
      if (files.length === maxEntries) throw new Error("The contained directory exceeds its entry limit.");
      files.push(entry.name);
    }
    return files;
  } finally { directory.closeSync(); }
}
