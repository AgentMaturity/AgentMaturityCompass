import { basename, join } from "node:path";
import { planSkill, HomeShelf } from "../importers/bringSkill.js";
import { resolveAmcHome } from "../credentials/credentialsPaths.js";
import { StepRefusal } from "../studio/localOwner.js";
import { unifiedDiff } from "../tools/builtin/lineDiff.js";
import { sha256Hex } from "../utils/hash.js";
import { cleanLabel } from "../utils/untrustedFence.js";
import type { GitAddress } from "./gitAddress.js";
import { changedFiles, type ChangedFile, type FetchedPlugin, type PickedFiles } from "./pluginGitFetch.js";
import { lookUpSkills, type SkillEntry } from "./skillDesk.js";
import { mainFile, nameOf, refuseTaking, repositoryName, skillFolders, type Taken } from "./skillFetch.js";
import { isOwnPlace, isTaken, putSkill } from "./skillsRemoved.js";
import type { SkillFolderFile } from "./skillTree.js";
import { markSkills, readSkillTrust, realSkillPath } from "./skillTrustStore.js";

/**
 * The newest version of a skill that a person took from an address, for the page Skills (src/api/skillsCarry.ts) and
 * `amc skills update`. AMC asks that address only when a person says so. It shows what is different, and after a second yes
 * the new version takes the place of the one that is here. That one stands among the removed skills then, and the new one
 * waits for a person's reading like every skill from somewhere else.
 */
const NOTHING = "Nothing was changed.", MOST_SHOWN = 200;
const refuse = (code: string, words: string): StepRefusal => new StepRefusal(409, code, `${words} ${NOTHING}`);

/** Where the skills of this computer came from that AMC can look for again: by the folder that each one stands in. */
function sources(): ReadonlyMap<string, GitAddress> {
  const store = readSkillTrust();
  if (store === "corrupt") return new Map();
  return new Map(Object.entries(store.marks).flatMap(([place, { source }]) =>
    source === undefined || !isOwnPlace(place) || !isTaken(place) ? [] : [[place, { ...source, host: new URL(source.url).host }] as const]));
}
export const skillsFromAddresses = (): string[] => [...sources().keys()].map(place => basename(place)).sort();
export const cameFrom = (place: string): { readonly address: string; readonly ref: string } | null => { const one = sources().get(place); return one === undefined ? null : { address: one.url, ref: one.ref ?? "" }; };

export interface SkillToRenew { readonly entry: SkillEntry; readonly source: GitAddress; readonly pick: PickedFiles }
/** `version`: the commit that a person looked at; without one it is the newest. */
export function skillToRenew(workspace: string, name: string, version = ""): SkillToRenew {
  refuseTaking(workspace);
  const from = sources(), entry = lookUpSkills(workspace, name).entries.find(one => one.card.name === name && one.removed === undefined && from.has(one.place));
  if (entry?.inspection === undefined) throw refuse("SKILL_NO_ADDRESS", "AMC does not know an address for this skill. Take it from its address once more, and AMC remembers it.");
  const source = { ...from.get(entry.place)!, commit: version };
  return { entry, source, pick: skillFolders(source, [source.folder]) };
}

export interface NewerSkill { readonly name: string; readonly address: string; readonly host: string; readonly version: string; readonly date: string;
  /** Of all files that would come. The second fetch has to bring the same. Null when nothing is different. */
  readonly digest: string | null;
  readonly changed: readonly ChangedFile[];
  /** What is different in SKILL.md, in the way of `diff -u`. */
  readonly text: string;
  readonly notes: readonly string[] }

const marks = (files: readonly SkillFolderFile[]): [string, string][] => files.map(({ path, bytes }) => [path, sha256Hex(bytes)]);
const mainText = (files: readonly SkillFolderFile[]): string => files.find(one => one.path === "SKILL.md")?.bytes.toString("utf8") ?? "";

function compare({ entry, source }: SkillToRenew, { tree }: FetchedPlugin): { readonly files: readonly SkillFolderFile[]; readonly digest: string; readonly changed: readonly ChangedFile[]; readonly text: string; readonly notes: readonly string[] } {
  const { name } = entry.card, fallback = source.folder === "" ? repositoryName(source.url) : basename(source.folder), called = nameOf(mainFile(tree, source.folder) ?? Buffer.alloc(0), fallback);
  if (called !== name) throw refuse("SKILL_OTHER_NAME", `The newest version has the name ${cleanLabel(called)}. Take that one from its address as a skill of its own.`);
  const { copy, shown } = planSkill({ item: { id: "", kind: "skill", name, size: null }, root: tree, rel: source.folder }, new HomeShelf(realSkillPath(resolveAmcHome())).without(name));
  if (copy?.kind !== "skill") throw refuse("SKILL_NOT_TAKEN", `AMC cannot take the newest version. ${shown.why ?? ""}`.trim());
  const before = entry.inspection!.files, files = copy.files.map(({ path, bytes }) => ({ path, bytes }));
  return { files, digest: copy.digest, changed: changedFiles(marks(before), marks(files)), text: unifiedDiff("SKILL.md", mainText(before), mainText(files)).text,
    notes: [...shown.warnings, ...shown.changed, ...shown.leftOut.map(({ what, why }) => `${what} stayed behind. ${why}`)] };
}

export function lookAtNewer(one: SkillToRenew, fetched: FetchedPlugin): NewerSkill {
  const { changed, digest, text, notes } = compare(one, fetched), same = changed.length === 0;
  return { name: one.entry.card.name, address: one.source.url, host: one.source.host, version: fetched.commit, date: fetched.date, digest: same ? null : digest,
    changed: changed.slice(0, MOST_SHOWN).map(({ path, how }) => ({ path: cleanLabel(path), how })), text, notes: same ? [] : notes };
}

/** Puts the version in place that the person looked at (`digest`), and keeps the one from before. */
export function planNewer(one: SkillToRenew, fetched: FetchedPlugin, digest: string): Taken {
  const { files, digest: now, notes, changed } = compare(one, fetched), { place, skill, card } = one.entry, { url, ref, folder } = one.source, { commit } = fetched;
  if (now !== digest || changed.length === 0) throw refuse("SKILL_CHANGED", "The address gave other files than before. Look at it again.");
  const home = realSkillPath(resolveAmcHome());
  return { name: card.name, digest, notes, step: { row: { auditType: "SKILL_ADDED", payload: { decision: "newer version", skill: card.name, address: url, commit, folder, treeSha256: digest, before: card.digest } }, run: () => {
    markSkills([join(home, "skills", basename(place))], { origin: "imported", from: url, source: { url, commit, folder, ...(ref !== undefined && { ref }) } }); // first, so it never stands there unmarked
    putSkill(`skills/${basename(place)}`, files, skill);
  } } };
}
