import { createZipArchive } from "../evidence/zip.js";
import { StepRefusal } from "../studio/localOwner.js";
import { isClosedPath } from "../toolhub/closedPaths.js";
import { readContainedOrNull } from "../utils/containedFs.js";
import { cleanLabel } from "../utils/untrustedFence.js";
import { identifiersIn } from "../you/aboutYouText.js";
import type { AddonStep } from "./pluginDesk.js";
import { lookUpSkills } from "./skillDesk.js";
import { SKILL_SIGNATURE_FILE, skillTreeDigest, type SkillFolderFile } from "./skillTree.js";
import { keyLineOf } from "./skillTreeScan.js";

/**
 * A skill as one file that a person can give to somebody: the SKILL.md itself, or a ZIP of its folder with the same bytes
 * and its signature. One with a key in it does not leave. What looks like a person's address or number is said first.
 */
const NOTHING = "Nothing was saved.", SIGNATURE_BYTES = 64 * 1024, MOST_WARNINGS = 5;
const refuse = (code: string, words: string): StepRefusal => new StepRefusal(409, code, `${words} ${NOTHING}`);
interface PackedSkill { readonly file: string; readonly bytes: Buffer; readonly warnings: readonly string[]; readonly row: AddonStep["row"] }

/** What may point to a person, by file and line, and never the words themselves. */
function personalIn(files: readonly SkillFolderFile[]): string[] {
  const seen = files.filter(({ bytes }) => !bytes.includes(0)).flatMap(({ path, bytes }) =>
    bytes.toString("utf8").split("\n").flatMap((line, at) => identifiersIn(line).map(kind => `It holds what looks like ${kind} (${cleanLabel(path)}, line ${at + 1}).`)));
  return seen.length <= MOST_WARNINGS ? seen : [...seen.slice(0, MOST_WARNINGS), `And ${seen.length - MOST_WARNINGS} more places like these.`];
}

/** `digest`: the version that a person looks at. The terminal has none and means the one that stands here now. */
export function packSkill(workspace: string, name: string, digest?: string): PackedSkill {
  const named = lookUpSkills(workspace, name).entries.filter(one => one.card.name === name);
  if (named.length === 0) throw new StepRefusal(404, "SKILL_UNKNOWN", "AMC has no skill with this name. Open the list again.");
  const one = named.find(({ card, removed }) => digest === undefined ? removed === undefined : card.digest === digest), files: SkillFolderFile[] = [];
  if (one === undefined) throw refuse("SKILL_CHANGED", "Its files changed meanwhile. Open the list again.");
  // The bytes that made this fingerprint are the bytes that leave.
  if (one.skill === undefined || one.card.digest === null || skillTreeDigest(one.skill, files) !== one.card.digest) throw refuse("SKILL_UNREADABLE", "AMC cannot read this skill whole.");
  const closed = files.find(({ path }) => isClosedPath(path));
  if (closed !== undefined) throw refuse("SKILL_HOLDS_KEY", `It has the file ${cleanLabel(closed.path)}, which usually holds a key. Take it out first.`);
  for (const { path, bytes } of files) {
    const line = keyLineOf(bytes.toString("utf8"));
    if (line !== null) throw refuse("SKILL_HOLDS_KEY", `It holds what looks like a key (${cleanLabel(path)}, line ${line}). Take it out first.`);
  }
  const folder = one.skill.directory, signature = folder === undefined ? null : readContainedOrNull(folder, SKILL_SIGNATURE_FILE, SIGNATURE_BYTES);
  const short = name.split(":").pop()!, all = signature === null ? files : [...files, { path: SKILL_SIGNATURE_FILE, bytes: signature }];
  const single = all.length === 1;
  return { file: single ? folder === undefined ? `${short}.md` : "SKILL.md" : `${short}.zip`, warnings: personalIn(files),
    bytes: single ? files[0]!.bytes : createZipArchive(all.map(({ path, bytes }) => ({ path: `${short}/${path}`, bytes }))),
    row: { auditType: "SKILL_GIVEN", payload: { skill: name, treeSha256: one.card.digest, files: all.length } } };
}
