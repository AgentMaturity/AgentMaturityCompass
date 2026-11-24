/**
 * HP-35 review (H1, M2, L2): every file the harness record reads itself goes through the contained reader
 * (`readContainedOrNull`: plain path segments under the root, no link anywhere on the way, a regular file only, opened
 * non-blocking, size-capped), so a named pipe, a device, a link or an oversize file becomes a fixed problem code and
 * never blocks or crashes session open or `amc harness show`. Digests are cached per process by (path, size, mtime,
 * inode), so an unchanged file is not hashed again on every chat turn. Folder walks are capped by count and bytes.
 */
import { lstatSync, readdirSync, type Stats } from "node:fs";
import { join, relative } from "node:path";
import YAML from "yaml";
import { readContainedOrNull } from "../utils/containedFs.js";
import { sha256Hex } from "../utils/hash.js";
import { canonicalize } from "../utils/json.js";

/** A component value that could not be read, with a fixed code (never an error text with a path). */
export class HarnessReadError extends Error {
  constructor(readonly code: string) { super(code); }
}

export const MAX_HARNESS_FILE_BYTES = 1024 * 1024;

function problemCode(root: string, rel: string, error: unknown): string {
  if (error instanceof Error && /exceeds \d+ bytes/.test(error.message)) return "too-large";
  if (error instanceof Error && /unsafe path/.test(error.message)) return "path-not-allowed";
  let stat: Stats | null = null;
  try { stat = lstatSync(join(root, rel)); } catch { stat = null; } // the original error is classified below instead
  if (stat?.isSymbolicLink()) return "link-not-followed";
  if (stat !== null && !stat.isFile() && !stat.isDirectory()) return "not-regular-file";
  if (error instanceof Error && /symlink|not a directory/.test(error.message)) return "link-not-followed";
  if (error instanceof Error && /hard link/.test(error.message)) return "hard-link";
  return "unreadable";
}

/** The bytes of `root/rel`, or null when absent. A file that is not a plain bounded regular file throws HarnessReadError. */
export function harnessFileBytes(root: string, rel: string, maxBytes = MAX_HARNESS_FILE_BYTES): Buffer | null {
  try {
    return readContainedOrNull(root, rel, maxBytes);
  } catch (error) {
    throw new HarnessReadError(problemCode(root, rel, error));
  }
}

const cache = new Map<string, { stamp: string; value: string | null }>();

/** One digest per (path, size, mtime, inode) per process; recomputed whenever any of them moves. */
function cached(root: string, rel: string, compute: (bytes: Buffer) => string): string | null {
  const key = `${root}\0${rel}\0${compute.name}`;
  let stat: Stats | null;
  try { stat = lstatSync(join(root, rel)); } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw new HarnessReadError("unreadable");
  }
  const stamp = `${stat.size}:${stat.mtimeMs}:${stat.ino}:${stat.mode}`;
  const hit = cache.get(key);
  if (hit?.stamp === stamp) return hit.value;
  const bytes = harnessFileBytes(root, rel);
  const value = bytes === null ? null : compute(bytes);
  cache.set(key, { stamp, value });
  return value;
}

function bytesDigest(bytes: Buffer): string { return sha256Hex(bytes); }

/** Parsed YAML or JSON, hashed in canonical form: line endings, comments and key order do not move it (L2). */
function structuredDigest(bytes: Buffer): string {
  let parsed: unknown;
  try { parsed = YAML.parse(bytes.toString("utf8")); } catch { throw new HarnessReadError("invalid-structure"); }
  return sha256Hex(canonicalize(parsed ?? null));
}

/** SHA-256 of a free-text file's bytes; null when absent. */
export function fileDigest(root: string, rel: string): string | null { return cached(root, rel, bytesDigest); }

/** SHA-256 of a YAML or JSON file's parsed canonical form; null when absent. */
export function structuredFileDigest(root: string, rel: string): string | null { return cached(root, rel, structuredDigest); }

export interface WalkCaps { readonly files: number; readonly bytes: number }
export const RESOURCE_WALK_CAPS: WalkCaps = { files: 5000, bytes: 64 * 1024 * 1024 };

/**
 * Lists the files under `paths` by lstat only (no read, no link followed) for a cheap fingerprint, or reports that the
 * walk passed its caps. Nothing is read here.
 */
export function statWalk(root: string, paths: readonly string[], caps: WalkCaps = RESOURCE_WALK_CAPS):
  { readonly fingerprint: string } | { readonly capped: { readonly files: number; readonly bytes: number } } {
  const entries: string[] = [];
  let files = 0, bytes = 0;
  const visit = (path: string): boolean => {
    let stat: Stats;
    try { stat = lstatSync(path); } catch { return true; } // absent: nothing to list
    if (stat.isDirectory()) {
      for (const name of readdirSync(path).sort()) if (!visit(join(path, name))) return false;
      return true;
    }
    files += 1; bytes += stat.size;
    entries.push(`${relative(root, path)}:${stat.size}:${stat.mtimeMs}:${stat.ino}:${stat.mode}`);
    return files <= caps.files && bytes <= caps.bytes;
  };
  for (const path of paths) if (!visit(path)) return { capped: { files, bytes } };
  return { fingerprint: sha256Hex(entries.join("\n")) };
}

const walked = new Map<string, { fingerprint: string; value: string }>();

/** Runs `compute` only when the folder fingerprint moved since the last call with the same key (M2). */
export function cachedByWalk(key: string, fingerprint: string, compute: () => string): string {
  const hit = walked.get(key);
  if (hit?.fingerprint === fingerprint) return hit.value;
  const value = compute();
  walked.set(key, { fingerprint, value });
  return value;
}
