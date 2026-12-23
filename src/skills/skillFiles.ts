import { lstatSync, opendirSync } from "node:fs";
import { join } from "node:path";
import { isClosedPath } from "../toolhub/closedPaths.js";

/** The files a skill brings beside its SKILL.md, by path in its folder and size. */
export interface SkillFile { readonly name: string; readonly bytes: number }

/** The folders the Agent Skills standard names for them. */
const FOLDERS = ["scripts", "references", "assets"];
/** Names read in one folder: a skill that can be reviewed has at most 256 files and folders. */
const NAMES_READ = 256;
/** Files told to the AI in all. `skill.load` reads the others by their path too. */
export const SKILL_FILES_LISTED = 64;

/** The names in a folder, in order, at most `NAMES_READ`. */
function namesIn(folder: string): string[] {
  const names: string[] = [], directory = opendirSync(folder);
  try {
    for (let entry = directory.readSync(); entry !== null && names.length < NAMES_READ; entry = directory.readSync()) names.push(entry.name);
  } finally { directory.closeSync(); }
  return names.sort();
}

/**
 * The regular files beside SKILL.md and directly inside `scripts`, `references` and `assets`; a link is neither listed nor
 * followed, and a file that usually holds keys is not listed. Counted per skill, so many skills never use up a shared limit.
 */
export function listSkillFiles(directory: string): SkillFile[] {
  const entries = (folder: string) => namesIn(join(directory, folder))
    .map(name => ({ name: folder === "" ? name : `${folder}/${name}`, stat: lstatSync(join(directory, folder, name)) }));
  const top = entries("");
  const inside = top.filter(({ name, stat }) => stat.isDirectory() && FOLDERS.includes(name)).flatMap(({ name }) => {
    // One that cannot be read has no file the AI could read either.
    try { return entries(name); } catch { return []; }
  });
  return [...top, ...inside].filter(({ name, stat }) => stat.isFile() && name !== "SKILL.md" && !isClosedPath(name)).slice(0, SKILL_FILES_LISTED).map(({ name, stat }) => ({ name, bytes: stat.size }));
}
