import { judgeSkillFile, type Skill } from "./skillCatalog.js";
import { READY_TASKS } from "./ready/texts.js";
import { skillFilesDigest } from "./skillTree.js";

/**
 * The tasks that come with AMC, such as a review. They are skills of the lowest layer: a skill of a person with the same
 * name takes their place. Their text is a part of AMC and not a file, so nobody has to accept them, and the checks compare
 * the text with the one in the code instead of a file on the disk.
 */
const PLACE = "amc:ready/";
export const isReadyPlace = (place: string): boolean => place.startsWith(PLACE);

interface ReadyTask { readonly skill: Skill; readonly bytes: Buffer; readonly treeSha256: string }
export function readyTasks(): readonly ReadyTask[] {
  return READY_TASKS.map(({ name, file }) => {
    const bytes = Buffer.from(file), skill = judgeSkillFile(name, "skill", `${PLACE}${name}/SKILL.md`, bytes);
    if ("reason" in skill) throw new Error(`The ready task ${name} cannot be used: ${skill.reason}`);
    return { skill, bytes, treeSha256: skillFilesDigest([{ path: "SKILL.md", bytes }]) };
  });
}

/** Is this the text that is in the code? Null for a skill that does not come with AMC. */
export function readyAsWritten(skill: Pick<Skill, "name" | "sourcePath" | "digest">): boolean | null {
  return isReadyPlace(skill.sourcePath) ? readyTasks().some(one => one.skill.sourcePath === skill.sourcePath && one.skill.digest === skill.digest) : null;
}
