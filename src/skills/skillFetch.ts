import { basename, join } from "node:path";
import { HomeShelf, planSkill, planSkillFiles, staysThere } from "../importers/bringSkill.js";
import { staysBehind, type Copy, type Planned } from "../importers/bringTypes.js";
import { homeRefusal, placeSkill } from "../importers/configImport.js";
import { resolveAmcHome } from "../credentials/credentialsPaths.js";
import { StepRefusal } from "../studio/localOwner.js";
import { isPlainRelativePath, readContainedOrNull, writeContained } from "../utils/containedFs.js";
import { cleanLabel } from "../utils/untrustedFence.js";
import type { GitAddress } from "./gitAddress.js";
import type { AddonStep } from "./pluginDesk.js";
import type { FetchedPlugin, PickedFiles, TreeEntry } from "./pluginGitFetch.js";
import { FRONTMATTER, judgeSkillFile, SKILL_CATALOG_LIMITS } from "./skillCatalog.js";
import { listSkills, sentence } from "./skillDesk.js";
import { parseSkillFrontmatter } from "./skillFrontmatter.js";
import { refuseBeforeDeciding } from "./skillSteps.js";
import type { SkillFolderFile } from "./skillTree.js";
import { markSkills, realSkillPath } from "./skillTrustStore.js";

/**
 * One skill, or some, from a repository or from a folder that a person opened in the browser. AMC first shows which
 * folders hold a SKILL.md, then copies the chosen ones into its own folder, by the rules of a copy from another program
 * (src/importers/bringSkill.ts): plain files only, no keys, nothing is replaced, nothing is started. Each copy waits for a
 * person's reading. The caller asks for the password and writes the signed row before each step.
 */
const NOTHING = "Nothing was changed.", SKILLS_SHOWN = 200, MAIN = "SKILL.md";
const refuse = (code: string, words: string): StepRefusal => new StepRefusal(409, code, `${words} ${NOTHING}`);

export function refuseTaking(workspace: string): void {
  refuseBeforeDeciding(workspace);
  if (process.env.AMC_NO_SIGN === "1") throw new StepRefusal(409, "SKILL_NO_SIGNING", "AMC runs without signing here, so it changed nothing.");
  const broken = homeRefusal(realSkillPath(resolveAmcHome()));
  if (broken !== null) throw refuse("SKILL_RECORDS_UNREADABLE", sentence(broken));
}

/** A folder in a repository, as a person types or pastes it. */
function plainFolder(typed: string): string {
  const folder = typed.trim().replace(/^(?:\.?\/)+|\/+$/g, "");
  if (folder !== "" && (folder.length > 400 || folder.startsWith("-") || /[\0\r\n\\]/.test(folder) || folder.split("/").some(part => part === ".." || part === "."))) {
    throw refuse("SKILL_FOLDER", "AMC cannot read this folder. Write it as it stands in the repository, for example skills/letter.");
  }
  return folder;
}

const mainIn = (folder: string): string => folder === "" ? MAIN : `${folder}/${MAIN}`;
const folderOf = (path: string): string | null => path === MAIN ? "" : path.endsWith(`/${MAIN}`) ? path.slice(0, -MAIN.length - 1) : null;
const isPlainFile = ({ mode }: TreeEntry): boolean => mode === "100644" || mode === "100755";

/** Only the SKILL.md files, so a collection of any size can be looked at. */
export function skillCards({ folder }: Pick<GitAddress, "folder">): PickedFiles & { readonly found: () => { readonly cards: readonly TreeEntry[]; readonly more: number } } {
  let found: { cards: readonly TreeEntry[]; more: number } = { cards: [], more: 0 };
  return { folder: plainFolder(folder), found: () => found, files: entries => {
    const cards = entries.filter(one => folderOf(one.path) !== null && isPlainFile(one) && one.size <= SKILL_CATALOG_LIMITS.fileBytes);
    if (cards.length === 0) throw refuse("SKILL_NONE_FOUND", folder === "" ? "There is no skill in this version. A skill is a folder with a file SKILL.md in it." : `There is no skill in the folder ${cleanLabel(folder)} of this version.`);
    found = { cards: cards.slice(0, SKILLS_SHOWN), more: Math.max(0, cards.length - SKILLS_SHOWN) };
    return found.cards;
  } };
}

/** All files of the chosen folders. */
export const skillFolders = ({ folder }: Pick<GitAddress, "folder">, chosen: readonly string[]): PickedFiles => ({ folder: plainFolder(folder), files: entries => {
  const gone = chosen.find(one => !entries.some(({ path }) => path === mainIn(one)));
  if (gone !== undefined) throw refuse("SKILL_CHANGED", "One of these skills is not there any more. Look at the address again.");
  return entries.filter(({ path }) => chosen.some(one => one === "" || path.startsWith(`${one}/`)));
} });

/** Its file names a skill, as in Claude Code. Without a name there, its folder does, and for a skill at the top the repository. */
export function nameOf(bytes: Buffer, fallback: string): string {
  const parsed = parseSkillFrontmatter(FRONTMATTER.exec(bytes.toString("utf8"))?.[1] ?? "");
  return ("fields" in parsed ? parsed.fields.name : undefined) || fallback;
}
export const repositoryName = (url: string): string => basename(new URL(url).pathname).replace(/\.git$/, "");
export const mainFile = (tree: string, folder: string): Buffer | null => { try { return readContainedOrNull(join(tree, folder), MAIN, SKILL_CATALOG_LIMITS.fileBytes); } catch { return null; } };
/** What to do about a skill of the same name. The rest of the reasons say it themselves. */
const andThen = (why: string): string => why.startsWith("AMC already has a skill with this name") ? `${why} To take this one, remove the other one first.` : why;

/** Why no skill of this name can come, or null: AMC's own folder is one place, and the folders of other programs count too. */
function shelfOf(workspace: string): { readonly shelf: HomeShelf; readonly elsewhere: (name: string) => string | null } {
  const there = new Map(listSkills(workspace).skills.filter(one => one.state !== "refused").map(one => [one.name.toLowerCase(), one.from]));
  return { shelf: new HomeShelf(realSkillPath(resolveAmcHome())), elsewhere: name => { const from = there.get(name.toLowerCase()); return from === undefined ? null : `There is already a skill with this name (${from}). To take this one, remove the other one first.`; } };
}

interface FoundSkill { readonly folder: string; readonly name: string; readonly about: string;
  /** Why it cannot come, or null. */
  readonly why: string | null }
export interface FoundSkills { readonly address: string; readonly host: string; readonly version: string; readonly ref: string;
  /** When this version was made, or "". */
  readonly date: string; readonly folder: string; readonly skills: readonly FoundSkill[];
  /** How many more there are than AMC lists. */
  readonly more: number }

export function lookAtSkills({ tree, commit, date }: FetchedPlugin, source: GitAddress, pick: ReturnType<typeof skillCards>, workspace: string): FoundSkills {
  const { cards, more } = pick.found(), { shelf, elsewhere } = shelfOf(workspace);
  const skills = cards.map(({ path }): FoundSkill => {
    const folder = folderOf(path)!, bytes = mainFile(tree, folder), fallback = folder === "" ? repositoryName(source.url) : basename(folder);
    if (bytes === null) return { folder, name: cleanLabel(fallback), about: "", why: "AMC could not read its SKILL.md." };
    const name = nameOf(bytes, fallback), skill = judgeSkillFile(name, "skill", MAIN, bytes);
    if ("reason" in skill) return { folder, name: cleanLabel(name), about: "", why: sentence(skill.reason) };
    const why = elsewhere(name) ?? shelf.refusal(name, bytes.length);
    if (why === null) shelf.add(name, bytes.length);
    return { folder, name, about: cleanLabel(skill.description).slice(0, 300), why: why === null ? null : andThen(why) };
  });
  return { address: source.url, host: source.host, version: commit, ref: source.ref ?? "", date, folder: pick.folder, skills, more };
}

/** `notes`: what a person should know before they read it. */
export interface Taken { readonly name: string; readonly digest: string; readonly notes: readonly string[]; readonly step: AddonStep }
export interface Taking { readonly taken: readonly Taken[]; readonly left: readonly { readonly name: string; readonly why: string }[] }
type From = { readonly address: string; readonly commit: string; readonly folder: string; readonly ref?: string } | { readonly address: null };

function stepFor(name: string, { shown }: Planned, copy: Extract<Copy, { kind: "skill" }>, from: From): Taken {
  const home = realSkillPath(resolveAmcHome());
  return { name, digest: copy.digest, notes: [...shown.warnings, ...shown.changed, ...shown.leftOut.map(({ what, why }) => `${what} stayed behind. ${why}`)], step: {
    row: { auditType: "SKILL_ADDED", payload: { decision: "taken", skill: name, ...from, treeSha256: copy.digest } }, run: () => {
      markSkills([join(home, "skills", name)], { origin: "imported", from: from.address ?? "a folder of this computer",
        ...(from.address !== null && { source: { url: from.address, commit: from.commit, folder: from.folder, ...(from.ref !== undefined && { ref: from.ref }) } }) }); // first, so it never stands there unmarked
      placeSkill(home, name, rel => { for (const { path, bytes } of copy.files) writeContained(home, `${rel}/${path}`, bytes, 0o600); });
    } } };
}
function sorted(plans: readonly { readonly name: string; readonly planned: Planned; readonly from: From }[]): Taking {
  const taken: Taken[] = [], left: { name: string; why: string }[] = [];
  for (const { name, planned, from } of plans) {
    if (planned.copy?.kind === "skill") taken.push(stepFor(name, planned, planned.copy, from));
    else left.push({ name: cleanLabel(name), why: andThen(planned.shown.why ?? "AMC cannot take it.") });
  }
  return { taken, left };
}

export function planTaking({ tree, commit }: FetchedPlugin, { url, ref }: GitAddress, chosen: readonly string[], workspace: string): Taking {
  const { shelf, elsewhere } = shelfOf(workspace);
  return sorted(chosen.map(folder => {
    const name = nameOf(mainFile(tree, folder) ?? Buffer.alloc(0), folder === "" ? repositoryName(url) : basename(folder));
    const taken = elsewhere(name);
    return { name, planned: taken === null ? planSkill({ item: { id: "", kind: "skill", name, size: null }, root: tree, rel: folder }, shelf) : staysBehind(taken), from: { address: url, commit, folder, ...(ref !== undefined && { ref }) } };
  }));
}

const DEEPEST = 6, MOST_FILES = 256;
/** Files that the browser read from a folder. `folder` is the name of that folder; the paths begin below it. */
export function planFolder(folder: string, given: readonly SkillFolderFile[], workspace: string): Taking {
  const wrong = given.find(({ path }) => !isPlainRelativePath(path));
  if (wrong !== undefined) throw refuse("SKILL_FOLDER", `AMC cannot read the name ${cleanLabel(wrong.path)}. It reads letters, digits, dots, dashes and underscores only.`);
  if (given.length > MOST_FILES || given.some(({ path }) => path.split("/").length > DEEPEST + 1)) throw refuse("SKILL_FOLDER", "This is more than AMC takes at once: 256 files, and folders 6 levels deep.");
  if (new Set(given.map(({ path }) => path.toLowerCase())).size !== given.length) throw refuse("SKILL_FOLDER", "Two files in it have the same name.");
  const main = given.find(({ path }) => path === MAIN);
  if (main === undefined) throw refuse("SKILL_NONE_FOUND", "There is no file SKILL.md at the top of this folder. Choose the folder that it stands in.");
  const closed = (path: string): boolean => staysThere(path) || path.split("/").some((_, at, parts) => at > 0 && staysThere(`${parts.slice(0, at).join("/")}/`));
  const read = { files: given.filter(({ path }) => !closed(path)), left: given.map(({ path }) => path).filter(closed) }, name = nameOf(main.bytes, folder);
  const { shelf, elsewhere } = shelfOf(workspace), taken = elsewhere(name);
  return sorted([{ name, planned: taken === null ? planSkillFiles(name, read, shelf) : staysBehind(taken), from: { address: null } }]);
}
