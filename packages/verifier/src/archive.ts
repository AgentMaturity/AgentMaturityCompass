/**
 * Reads the members of a gzip-compressed tar archive (a .amcpass passport or a .amcbundle evidence bundle) into memory,
 * bounded, without writing anything to disk. Only regular files are read; directories, links and other entries are
 * skipped. POSIX (pax) and GNU long names are honoured. macOS tar's AppleDouble members (a name starting "._", which
 * carry file attributes, not content) are counted but not read. A name that appears twice is refused: two readers could
 * otherwise disagree on which copy is the record.
 */
import { gunzipSync } from "node:zlib";

import { ARCHIVE_LIMITS, readTarMembers } from "./tarMembers.js";
export { ARCHIVE_LIMITS, isGzip } from "./tarMembers.js";

const MiB = 1024 * 1024;
export interface Archive {
  members: Map<string, Buffer>;
  /** AppleDouble attribute members that were skipped. */
  appleDouble: number;
}

/** Throws the reason when the bytes are not a well-formed gzip-compressed tar archive within the limits. */
export function readTarGz(bytes: Uint8Array): Archive {
  let tar: Buffer;
  try {
    tar = gunzipSync(bytes, { maxOutputLength: ARCHIVE_LIMITS.expanded });
  } catch (error) {
    throw new Error(`not a readable gzip archive within ${ARCHIVE_LIMITS.expanded / MiB} MiB (${error instanceof Error ? error.message : String(error)})`);
  }
  const { members, appleDouble } = readTarMembers(tar);
  return { members: new Map([...members].map(([name, bytes]) => [name, Buffer.from(bytes)])), appleDouble };
}

/**
 * The members under one top folder (`amc-passport/`), or at the root when the archive has no such folder, keyed by
 * their path below it. Null when `marker` is in neither place.
 */
export function rootedAt(archive: Archive, folder: string, marker: string): Map<string, Buffer> | null {
  for (const prefix of [`${folder}/`, ""]) {
    if (!archive.members.has(`${prefix}${marker}`)) continue;
    const out = new Map<string, Buffer>();
    for (const [name, data] of archive.members) if (name.startsWith(prefix)) out.set(name.slice(prefix.length), data);
    return out;
  }
  return null;
}
