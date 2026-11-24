import { lstatSync, readdirSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { readContainedOrNull } from "../utils/containedFs.js";
import { sha256Hex } from "../utils/hash.js";
import { canonicalize } from "../utils/json.js";

/**
 * HP-29: one digest over every file of a skill, so a review or a signature covers what the model can be pointed at
 * (`renderSkillContext` lists the files beside SKILL.md for `fs.read`), not SKILL.md alone.
 *
 * The walk never follows a link: a symbolic link or special file anywhere refuses the digest. It is bounded in
 * depth, files and bytes; past any bound the digest is null, and a skill with no digest can be neither reviewed nor
 * signed. `SKILL.sig.json`, the signature itself, is left out of the digest it signs. A command file's digest is its own.
 */
export const SKILL_SIGNATURE_FILE = "SKILL.sig.json";
const LIMITS = Object.freeze({ depth: 6, files: 256, bytes: 2 * 1024 * 1024 });

type Entry = { readonly path: string; readonly type: "file" | "dir"; readonly executable?: true; readonly sha256?: string };
type Collected = { readonly path: string; readonly bytes: Buffer };

function walk(root: string, rel: string, depth: number, out: Entry[], budget: { bytes: number }, files?: Collected[]): void {
  if (depth > LIMITS.depth) throw new Error("skill tree too deep");
  for (const name of readdirSync(join(root, rel)).sort()) {
    const path = rel.length === 0 ? name : `${rel}/${name}`;
    if (out.length >= LIMITS.files) throw new Error("skill tree has too many files");
    const stat = lstatSync(join(root, path));
    // A link anywhere (the signature file included) refuses the digest, so the skill is held, never decided around it.
    if (stat.isSymbolicLink()) throw new Error(`${path} is a symbolic link`);
    if (path === SKILL_SIGNATURE_FILE) { if (!stat.isFile()) throw new Error(`${path} is not a regular file`); continue; }
    if (stat.isDirectory()) { out.push({ path, type: "dir" }); walk(root, path, depth + 1, out, budget, files); }
    else if (stat.isFile()) {
      if ((budget.bytes -= stat.size) < 0) throw new Error("skill tree too large");
      const bytes = readContainedOrNull(root, path, LIMITS.bytes);
      if (bytes === null) throw new Error("file vanished during the walk");
      // L1: the type and the executable bit are part of what was reviewed, not only the bytes.
      out.push({ path, type: "file", ...((stat.mode & 0o111) !== 0 ? { executable: true as const } : {}), sha256: sha256Hex(bytes) });
      files?.push({ path, bytes });
    } else throw new Error(`${path} is a special file`);
  }
}

/** Every regular file of a skill folder with its bytes (same walk, same bounds), or null when it cannot be walked. */
export function readSkillFiles(directory: string): readonly Collected[] | null {
  const files: Collected[] = [];
  try { walk(directory, "", 0, [], { bytes: LIMITS.bytes }, files); }
  catch (error) { if (error instanceof Error) return null; throw error; }
  return files;
}

/** The file changed between the catalog's parse and this read: hold it, never decide a tier on other bytes. */
export const TREE_CHANGED = "changed";

/**
 * The digest of a skill's directory (or of a command file), null when it is too large or cannot be read, or
 * TREE_CHANGED when the SKILL.md (or command file) read now does not hash to `skill.digest`, the digest of the bytes the
 * catalog parsed. So a tier, a review and a signature are always decided on the same bytes the model would be given.
 */
export function skillTreeDigest(skill: { readonly directory?: string; readonly digest: string; readonly sourcePath: string }): string | null {
  if (skill.directory === undefined) return commandDigest(skill);
  const entries: Entry[] = [];
  try {
    walk(skill.directory, "", 0, entries, { bytes: LIMITS.bytes });
  } catch (error) {
    // Too large, or unreadable: no digest, and the caller holds the skill with that reason (never loads it unreviewed).
    if (error instanceof Error) return null;
    throw error;
  }
  if (entries.find(entry => entry.path === "SKILL.md")?.sha256 !== skill.digest) return TREE_CHANGED;
  return sha256Hex(canonicalize({ type: "amc.skill-tree", version: 2, entries }));
}

function commandDigest(skill: { readonly digest: string; readonly sourcePath: string }): string | null {
  let bytes: Buffer | null;
  try { bytes = readContainedOrNull(dirname(skill.sourcePath), basename(skill.sourcePath), LIMITS.bytes); }
  catch (error) { if (error instanceof Error) return null; throw error; }
  if (bytes === null) return null;
  return sha256Hex(bytes) === skill.digest ? skill.digest : TREE_CHANGED;
}
