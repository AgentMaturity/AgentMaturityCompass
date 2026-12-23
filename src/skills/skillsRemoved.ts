import { houseChanged } from "../org/houseEvents.js";
import { randomBytes } from "node:crypto";
import { lstatSync, renameSync } from "node:fs";
import { basename, dirname, join, relative, sep } from "node:path";
import { resolveAmcHome } from "../credentials/credentialsPaths.js";
import { ensureContainedDir, isPlainRelativePath, listContainedDir } from "../utils/containedFs.js";
import { buildSkillCatalog, type Skill } from "./skillCatalog.js";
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
function pathIn(home: string, place: string): string {
  const rel = relative(home, place).split(sep).join("/");
  if (!/^(?:skills\/[^/]+|commands\/(?:[^/]+\/)?[^/]+\.md)$/.test(rel) || !isPlainRelativePath(rel)) throw new Error("Only a skill in AMC's own folder can be moved.");
  return rel;
}

/** Moves one skill (its folder, or its command file) out of AMC's home, in one step. */
export function setSkillAside(skill: SkillPlace, amcHome: string = resolveAmcHome()): void {
  const home = realSkillPath(amcHome), rel = pathIn(home, realSkillPath(placeOf(skill)));
  const lot = `${FOLDER}/${new Date().toISOString().replace(/[-:.]/g, "")}-${randomBytes(4).toString("hex")}`;
  renameSync(join(home, rel), join(ensureContainedDir(home, `${lot}/${dirname(rel)}`), basename(rel)));
  houseChanged(amcHome, "SKILLS_CHANGED");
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
