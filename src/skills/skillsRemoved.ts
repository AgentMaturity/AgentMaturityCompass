import { houseChanged } from "../org/houseEvents.js";
import { randomBytes } from "node:crypto";
import { lstatSync, renameSync } from "node:fs";
import { basename, dirname, join, relative, sep } from "node:path";
import { resolveAmcHome } from "../credentials/credentialsPaths.js";
import { ensureContainedDir, isPlainRelativePath, listContainedDir, writeContained } from "../utils/containedFs.js";
import { buildSkillCatalog, type Skill } from "./skillCatalog.js";
import type { SkillFolderFile } from "./skillTree.js";
import { realSkillPath } from "./skillTrustStore.js";

/**
 * Where a skill goes that is taken out of AMC's home. Nothing is destroyed: each one is moved whole into a folder of its
 * own under `<AMC home>/removed-skills`, at the same place it had in the home, and can be moved back from there. No run
 * reads that folder.
 */
const FOLDER = "removed-skills";

/** The folder of a skill, or the file of a command. */
type SkillPlace = Pick<Skill, "directory" | "sourcePath">;
/** A removed skill, as it was read just now, and the folder it was moved into. */
export interface RemovedSkill { readonly skill: Skill; readonly lot: string }

const placeOf = (skill: SkillPlace): string => skill.directory ?? skill.sourcePath;

/** Its path in the home: `skills/<name>`, `commands/<name>.md` or `commands/<ns>/<name>.md`. */
const IN_HOME = /^(?:skills\/[^/]+|commands\/(?:[^/]+\/)?[^/]+\.md)$/;
/** Does a skill at this real path belong to AMC's own folder? */
export function isOwnPlace(place: string, amcHome: string = resolveAmcHome()): boolean {
  const rel = relative(realSkillPath(amcHome), place).split(sep).join("/");
  return IN_HOME.test(rel) && isPlainRelativePath(rel);
}
function pathIn(home: string, place: string): string {
  const rel = relative(home, place).split(sep).join("/");
  if (!IN_HOME.test(rel) || !isPlainRelativePath(rel)) throw new Error("Only a skill in AMC's own folder can be moved.");
  return rel;
}

const newLot = (): string => `${FOLDER}/${new Date().toISOString().replace(/[-:.]/g, "")}-${randomBytes(4).toString("hex")}`;

/** Moves one skill (its folder, or its command file) out of AMC's home, in one step. */
export function setSkillAside(skill: SkillPlace, amcHome: string = resolveAmcHome()): void {
  const home = realSkillPath(amcHome), rel = pathIn(home, realSkillPath(placeOf(skill)));
  const lot = newLot();
  renameSync(join(home, rel), join(ensureContainedDir(home, `${lot}/${dirname(rel)}`), basename(rel)));
  houseChanged(amcHome, "SKILLS_CHANGED");
}

const PLUGIN_COPY = /^claude-plugins\/[^/]+$/;
/** Moves the copy of a plugin that AMC fetched out of the folder where AMC reads it. A folder that somebody else keeps is never touched; then it answers false. */
export function setPluginAside(root: string, amcHome: string = resolveAmcHome()): boolean {
  const home = realSkillPath(amcHome), rel = relative(home, realSkillPath(root)).split(sep).join("/");
  if (!PLUGIN_COPY.test(rel) || !isPlainRelativePath(rel) || !isTaken(join(home, rel))) return false;
  renameSync(join(home, rel), join(ensureContainedDir(home, `${newLot()}/${dirname(rel)}`), basename(rel)));
  return true;
}

/** Every removed skill, the one removed last first. */
export function removedSkills(amcHome: string = resolveAmcHome(), options?: Parameters<typeof buildSkillCatalog>[2]): RemovedSkill[] {
  const home = realSkillPath(amcHome);
  return listContainedDir(home, FOLDER).sort().reverse()
    .flatMap(lot => buildSkillCatalog([join(home, FOLDER, lot, "skills")], undefined, options).skills.map(skill => ({ skill, lot })));
}

/** The place a removed skill had, and has again after `bringSkillBack`. */
export function placeBefore({ skill, lot }: RemovedSkill, amcHome: string = resolveAmcHome()): string {
  const home = realSkillPath(amcHome);
  return join(home, pathIn(join(home, FOLDER, lot), placeOf(skill)));
}

export const isTaken = (place: string): boolean => lstatSync(place, { throwIfNoEntry: false }) !== undefined;

/** Moves a removed skill back to where it was. Refuses when something stands there now: nothing is replaced. */
export function bringSkillBack(removed: RemovedSkill, amcHome: string = resolveAmcHome()): void {
  const home = realSkillPath(amcHome), place = placeBefore(removed, amcHome);
  ensureContainedDir(home, dirname(pathIn(home, place)));
  if (isTaken(place)) throw new Error("Another skill with this name stands in its place now.");
  renameSync(placeOf(removed.skill), place);
  houseChanged(amcHome, "SKILLS_CHANGED");
}

/**
 * Puts a new version at `rel` in AMC's home, and sets the one that stood there aside. The files are written among the
 * removed skills first and moved from there, so nothing is lost when this stops in the middle. A command has one file with the path "".
 */
export function putSkill(rel: string, files: readonly SkillFolderFile[], before: SkillPlace | undefined, amcHome: string = resolveAmcHome()): void {
  const home = realSkillPath(amcHome), place = join(home, rel), lot = newLot();
  pathIn(home, place);
  for (const { path, bytes, executable } of files) {
    const target = `${lot}/${rel}${path === "" ? "" : `/${path}`}`;
    ensureContainedDir(home, dirname(target));
    writeContained(home, target, bytes, executable ? 0o700 : 0o600, "create");
  }
  ensureContainedDir(home, dirname(rel));
  if (before !== undefined) setSkillAside(before, amcHome);
  if (isTaken(place)) throw new Error("Another skill with this name stands in its place now.");
  renameSync(join(home, lot, rel), place);
}
