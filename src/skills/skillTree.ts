import { lstatSync, readdirSync, readlinkSync } from "node:fs";
import { join } from "node:path";
import { readContainedOrNull } from "../utils/containedFs.js";
import { sha256Hex } from "../utils/hash.js";
import { canonicalize } from "../utils/json.js";

/**
 * HP-29: one digest over every file of a skill, so a review or a signature covers what the model can be pointed at
 * (`renderSkillContext` lists the files beside SKILL.md for `fs.read`), not SKILL.md alone.
 *
 * The walk never follows a link: a symbolic link is recorded by its target text, never read through. It is bounded in
 * depth, files and bytes; past any bound the digest is null, and a skill with no digest can be neither reviewed nor
 * signed. `SKILL.sig.json`, the signature itself, is left out of the digest it signs. A command file's digest is its own.
 */
export const SKILL_SIGNATURE_FILE = "SKILL.sig.json";
const LIMITS = Object.freeze({ depth: 6, files: 256, bytes: 2 * 1024 * 1024 });

type Entry = { readonly path: string; readonly link?: string; readonly sha256?: string };

function walk(root: string, rel: string, depth: number, out: Entry[], budget: { bytes: number }): void {
  if (depth > LIMITS.depth) throw new Error("skill tree too deep");
  for (const name of readdirSync(join(root, rel)).sort()) {
    const path = rel.length === 0 ? name : `${rel}/${name}`;
    if (path === SKILL_SIGNATURE_FILE) continue;
    if (out.length >= LIMITS.files) throw new Error("skill tree has too many files");
    const stat = lstatSync(join(root, path));
    if (stat.isSymbolicLink()) out.push({ path, link: readlinkSync(join(root, path)) });
    else if (stat.isDirectory()) walk(root, path, depth + 1, out, budget);
    else if (stat.isFile()) {
      if ((budget.bytes -= stat.size) < 0) throw new Error("skill tree too large");
      const bytes = readContainedOrNull(root, path, LIMITS.bytes);
      if (bytes === null) throw new Error("file vanished during the walk");
      out.push({ path, sha256: sha256Hex(bytes) });
    } else out.push({ path, link: "(special file)" });
  }
}

/** The digest of a skill's directory (or of a command file), or null when it is too large or cannot be read. */
export function skillTreeDigest(skill: { readonly directory?: string; readonly digest: string }): string | null {
  if (skill.directory === undefined) return skill.digest;
  const entries: Entry[] = [];
  try {
    walk(skill.directory, "", 0, entries, { bytes: LIMITS.bytes });
  } catch (error) {
    // Too large, or unreadable: no digest, and the caller holds the skill with that reason (never loads it unreviewed).
    if (error instanceof Error) return null;
    throw error;
  }
  return sha256Hex(canonicalize({ type: "amc.skill-tree", version: 1, entries }));
}
