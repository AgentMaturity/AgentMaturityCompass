import { lstatSync, readdirSync, realpathSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { isPlainRelativePath, readContainedOrNull } from "../utils/containedFs.js";
import { sha256Hex } from "../utils/hash.js";
import { canonicalize } from "../utils/json.js";
import { cleanLabel } from "../utils/untrustedFence.js";

/**
 * HP-29: one digest over every file of a skill, so a review or a signature covers what the model can be pointed at
 * (`renderSkillContext` lists the skill's other files, and `skill.load` reads one), not SKILL.md alone.
 *
 * The walk never follows a link: a symbolic link or special file anywhere refuses the digest. It is bounded in
 * depth, files and bytes; past any bound the digest is null, and a skill with no digest can be neither reviewed nor
 * signed. `SKILL.sig.json`, the signature itself, is left out of the digest it signs. A command file's digest is its own.
 */
export const SKILL_SIGNATURE_FILE = "SKILL.sig.json";
const LIMITS = Object.freeze({ depth: 6, files: 256, bytes: 2 * 1024 * 1024 });

type Entry = { readonly path: string; readonly type: "file" | "dir"; readonly executable?: true; readonly sha256?: string };
/** A file of a skill folder, by its path in the folder. */
export interface SkillFolderFile { readonly path: string; readonly bytes: Buffer; readonly executable?: true }
/** Why a folder cannot be read whole, in words a person can act on. */
class FolderRefusal extends Error {}

/** `leftOut` names what is not to be opened: a file, or a folder with a "/" at its end. It stands in no digest then, so only a copy is read this way. */
function walk(root: string, rel: string, depth: number, out: Entry[], budget: { bytes: number }, files?: SkillFolderFile[], leftOut?: (path: string) => boolean, read = readContainedOrNull): void {
  if (realpathSync(join(root, rel)) !== resolve(root, rel)) throw new FolderRefusal("a folder is a link, which AMC does not follow");
  if (depth > LIMITS.depth) throw new FolderRefusal(`it has folders more than ${LIMITS.depth} levels deep`);
  for (const name of readdirSync(join(root, rel)).sort()) {
    const path = rel.length === 0 ? name : `${rel}/${name}`;
    if (out.length >= LIMITS.files) throw new FolderRefusal(`it has more than ${LIMITS.files} files and folders`);
    const stat = lstatSync(join(root, path));
    // A link anywhere (the signature file included) refuses the digest, so the skill is held, never decided around it.
    if (stat.isSymbolicLink()) throw new FolderRefusal(`${cleanLabel(path)} is a link, which AMC does not follow`);
    if (path === SKILL_SIGNATURE_FILE) { if (!stat.isFile()) throw new FolderRefusal(`${path} is not a normal file`); leftOut?.(path); continue; }
    if (!isPlainRelativePath(path)) throw new FolderRefusal(`${cleanLabel(path)} has a name AMC cannot read: letters, digits, dots, dashes and underscores only`);
    if (leftOut?.(stat.isDirectory() ? `${path}/` : path) === true) continue;
    if (stat.isDirectory()) { out.push({ path, type: "dir" }); walk(root, path, depth + 1, out, budget, files, leftOut, read); }
    else if (stat.isFile()) {
      if ((budget.bytes -= stat.size) < 0) throw new FolderRefusal(`it is larger than ${LIMITS.bytes / 1024 / 1024} MiB`);
      const bytes = read(root, path, LIMITS.bytes);
      if (bytes === null || bytes.length !== stat.size) throw new Error("file changed during the walk");
      // L1: the type and the executable bit are part of what was reviewed, not only the bytes.
      out.push({ path, type: "file", ...((stat.mode & 0o111) !== 0 ? { executable: true as const } : {}), sha256: sha256Hex(bytes) });
      files?.push({ path, bytes, ...((stat.mode & 0o111) !== 0 ? { executable: true as const } : {}) });
    } else throw new FolderRefusal(`${cleanLabel(path)} is not a normal file`);
  }
}

/** Every regular file of a skill folder with its bytes (same walk, same bounds), or why it cannot be read whole. What `leftOut` names is not opened, and is in `left`. */
export function readSkillFolder(directory: string, leftOut: (path: string) => boolean = () => false): { readonly files: readonly SkillFolderFile[]; readonly left: readonly string[] } | { readonly problem: string } {
  const files: SkillFolderFile[] = [], left: string[] = [];
  try { walk(directory, "", 0, [], { bytes: LIMITS.bytes }, files, path => leftOut(path) && left.push(path) > 0); }
  catch (error) {
    if (error instanceof FolderRefusal) return { problem: error.message };
    if (error instanceof Error) return { problem: "a file in it could not be read" };
    throw error;
  }
  return { files, left };
}

/** The file changed between the catalog's parse and this read: hold it, never decide a tier on other bytes. */
export const TREE_CHANGED = "changed";

type SkillSource = { readonly directory?: string; readonly digest: string; readonly sourcePath: string };

/**
 * The digest of a skill's directory (or of a command file), null when it is too large or cannot be read, or
 * TREE_CHANGED when the SKILL.md (or command file) read now does not hash to `skill.digest`, the digest of the bytes the
 * catalog parsed. So a tier, a review and a signature are always decided on the same bytes the model would be given.
 * `files`, when given, receives the files read for the digest: a caller that hands one over hands over those very bytes.
 */
export function skillTreeDigest(skill: SkillSource, files?: SkillFolderFile[], read = readContainedOrNull): string | null {
  return inspectSkillTree(skill, files, read).digest;
}

/** The reason for a refusal comes from the walk that found it. */
export function inspectSkillTree(skill: SkillSource, files?: SkillFolderFile[], read = readContainedOrNull): { digest: string | null; problem?: string } {
  if (skill.directory === undefined) return { digest: commandDigest(skill, files, read) };
  const entries: Entry[] = [];
  try {
    walk(skill.directory, "", 0, entries, { bytes: LIMITS.bytes }, files, undefined, read);
  } catch (error) {
    // Too large, or unreadable: no digest, and the caller holds the skill with that reason (never loads it unreviewed).
    if (error instanceof Error) return { digest: null, problem: error instanceof FolderRefusal ? error.message : "a file in it could not be read" };
    throw error;
  }
  return { digest: entries.find(entry => entry.path === "SKILL.md")?.sha256 === skill.digest ? digestOf(entries) : TREE_CHANGED };
}

const digestOf = (entries: readonly Entry[]): string => sha256Hex(canonicalize({ type: "amc.skill-tree", version: 2, entries }));
/** In the order of the walk: the names of one folder sorted, and a folder before what is in it. "\0" is lower than any sign of a name. */
const inWalkOrder = (path: string): string => path.replaceAll("/", "\0");
/** The digest that a skill's folder has when it holds these files and nothing else. A copy from another program is written as plain files; `asRead` keeps which ones may be started. */
export function skillFilesDigest(files: readonly SkillFolderFile[], asRead = false): string {
  const folders = new Set(files.flatMap(({ path }) => path.split("/").slice(0, -1).map((_, at, parts) => parts.slice(0, at + 1).join("/"))));
  return digestOf([...[...folders].map((path): Entry => ({ path, type: "dir" })), ...files.map(({ path, bytes, executable }): Entry => ({ path, type: "file", ...(asRead && executable ? { executable } : {}), sha256: sha256Hex(bytes) }))]
    .sort((a, b) => inWalkOrder(a.path) < inWalkOrder(b.path) ? -1 : 1));
}

function commandDigest(skill: { readonly digest: string; readonly sourcePath: string }, files: SkillFolderFile[] | undefined, read: typeof readContainedOrNull): string | null {
  let bytes: Buffer | null;
  try { bytes = read(dirname(skill.sourcePath), basename(skill.sourcePath), LIMITS.bytes); }
  catch (error) { if (error instanceof Error) return null; throw error; }
  if (bytes === null) return null;
  files?.push({ path: basename(skill.sourcePath), bytes });
  return sha256Hex(bytes) === skill.digest ? skill.digest : TREE_CHANGED;
}
