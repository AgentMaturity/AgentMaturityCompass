import { houseChanged } from "../org/houseEvents.js";
import { randomBytes } from "node:crypto";
import { existsSync, lstatSync, readdirSync, renameSync, rmSync, type Stats } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { resolveAmcHome } from "../credentials/credentialsPaths.js";
import { buildSkillCatalog, judgeSkillFile } from "../skills/skillCatalog.js";
import { readSkillFolder, skillTreeDigest } from "../skills/skillTree.js";
import { markSkills, readSkillTrust, realSkillPath } from "../skills/skillTrustStore.js";
import { ensureContainedDir, readContainedOrNull, writeContained } from "../utils/containedFs.js";

const lstatOrNull = (path: string): Stats | null => lstatSync(path, { throwIfNoEntry: false }) ?? null;

/**
 * HP-33: `amc import <folder> --skills-and-settings` reads a Claude Code (`~/.claude`, a project's `.claude`) or Codex
 * (`~/.codex`) folder. By default it only reports. With `--write` it copies each skill into `<AMC home>/skills` and marks
 * it `imported`, so it is held as unreviewed until a person reviews it (`amc skills inbox`). Settings are never applied:
 * permission allow-lists are reported and dropped (AMC never widens from another tool's settings); deny rules are
 * printed as candidates for stricter AMC policy, for a person to add. Nothing follows a symbolic link or runs anything.
 */
export const IMPORT_LIMITS = Object.freeze({ files: 256, bytes: 2 * 1024 * 1024, settingsBytes: 256 * 1024 });

export interface ConfigImportReport {
  readonly source: string;
  readonly mode: "report" | "write";
  readonly skills: readonly { readonly name: string; readonly from: string; readonly to: string; readonly action: "would-copy" | "copied" | "exists" | "refused"; readonly reason?: string; readonly treeSha256?: string | null }[];
  readonly settings: readonly { readonly file: string; readonly finding: string }[];
  readonly denyCandidates: readonly string[];
}

/**
 * Copy one skill folder's regular files into `<AMC home>/skills/<name>`, refusing links, special files and anything past
 * the bounds. Every write goes through writeContained under the AMC home (each folder on the way checked, an exclusive
 * no-follow temporary, a rename over nothing), so a link planted in AMC's home cannot redirect it.
 */
export function copyTree(from: string, home: string, toRel: string): void {
  let files = 0, bytes = 0;
  const walk = (rel: string, depth: number): void => {
    if (depth > 6) throw new Error("folder too deep");
    for (const name of readdirSync(join(from, rel)).sort()) {
      const path = rel.length === 0 ? name : `${rel}/${name}`;
      const stat = lstatSync(join(from, path));
      if (stat.isSymbolicLink() || !(stat.isFile() || stat.isDirectory())) throw new Error(`${path} is a link or special file`);
      if (stat.isDirectory()) { ensureContainedDir(home, `${toRel}/${path}`); walk(path, depth + 1); continue; }
      if (++files > IMPORT_LIMITS.files || (bytes += stat.size) > IMPORT_LIMITS.bytes) throw new Error("folder too large");
      const content = readContainedOrNull(from, path, IMPORT_LIMITS.bytes);
      if (content === null) throw new Error(`${path} vanished`);
      if (lstatOrNull(join(home, toRel, path)) !== null) throw new Error(`${path} already exists in the target`);
      writeContained(home, `${toRel}/${path}`, content, 0o644);
    }
  };
  ensureContainedDir(home, toRel);
  walk("", 0);
}

type SkillLine = ConfigImportReport["skills"][number];

/** What stops AMC's home from taking any copy, in words; null when nothing does. */
export function homeRefusal(home: string): string | null {
  for (const inner of ["skills", "state"]) {
    const stat = lstatOrNull(join(home, inner));
    if (stat !== null && !stat.isDirectory()) return `${join(home, inner)} is a link or not a folder`;
  }
  return readSkillTrust({ amcHome: home }) === "corrupt" ? "AMC's record of the skills you reviewed cannot be read" : null;
}

/** What stops this folder from becoming a skill a person can review, in words; null when nothing does. It only reads. */
function folderRefusal(from: string, name: string): string | null {
  if (lstatOrNull(join(from, "SKILL.md"))?.isFile() !== true) return "it has no SKILL.md";
  const read = readSkillFolder(from);
  if ("problem" in read) return read.problem;
  const text = read.files.find(file => file.path === "SKILL.md");
  if (text === undefined) return "it has no SKILL.md";
  const judged = judgeSkillFile(name, "skill", join(from, "SKILL.md"), text.bytes);
  return "reason" in judged ? judged.reason : null;
}

/**
 * Review L5: a skill is written into a fresh folder under `<AMC home>/state` (`fill` gets its path in the home), and
 * renamed into `<AMC home>/skills/<name>` only when all of it is there; anything else leaves no partial copy.
 */
export function placeSkill<T>(home: string, name: string, fill: (rel: string) => T): T {
  const to = join(home, "skills", name), tempRel = `state/import-${randomBytes(6).toString("hex")}`, temp = join(home, tempRel);
  try {
    const filled = fill(`${tempRel}/${name}`);
    ensureContainedDir(home, "skills");
    if (lstatOrNull(to) !== null) throw new Error("a skill of that name appeared in AMC's home meanwhile");
    renameSync(join(temp, name), to);
    houseChanged(home, "SKILLS_CHANGED");
    return filled;
  } finally {
    rmSync(temp, { recursive: true, force: true }); // only this import's own temporary folder
  }
}

/** One skill, checked as a skill before it reaches its place. A linked or broken one is refused and reported on its own; the others go on. */
function copyOne(from: string, name: string, home: string): SkillLine {
  const to = join(home, "skills", name);
  try {
    markSkills([to], { origin: "imported", from }); // marked first, so a skill that reaches its place is never unmarked
    const digest = placeSkill(home, name, rel => {
      copyTree(from, home, rel);
      const parsed = buildSkillCatalog([join(home, dirname(rel))], undefined, { commands: false });
      if (parsed.skills.length !== 1) throw new Error(parsed.problems[0]?.reason ?? "not a readable skill");
      return parsed.skills[0]!.digest;
    });
    return { name, from, to, action: "copied", treeSha256: skillTreeDigest({ directory: to, digest, sourcePath: join(to, "SKILL.md") }) };
  } catch (error) {
    return { name, from, to, action: "refused", reason: error instanceof Error ? error.message : String(error) };
  }
}

/** One skill folder. The report and the copy refuse the same things for the same reasons: both ask here first. */
export function importSkillFolder(path: string, write: boolean): SkillLine {
  // Both homes by their real path, so one reached through a link works too. A link at the skill itself or inside it is refused.
  const from = join(realSkillPath(dirname(path)), basename(path));
  const home = realSkillPath(resolveAmcHome()), name = basename(from), to = join(home, "skills", name);
  if (lstatOrNull(from)?.isDirectory() !== true) return { name, from, to: "", action: "refused", reason: "a link or not a folder" };
  if (lstatOrNull(to) !== null) return { name, from, to, action: "exists", reason: "a skill of that name is already in AMC's home; nothing was replaced" };
  const reason = homeRefusal(home) ?? folderRefusal(from, name);
  if (reason !== null) return { name, from, to: "", action: "refused", reason };
  return write ? copyOne(from, name, home) : { name, from, to, action: "would-copy" };
}

function importSkills(source: string, write: boolean): ConfigImportReport["skills"] {
  const root = join(source, "skills");
  if (lstatOrNull(root)?.isDirectory() !== true) return lstatOrNull(root) === null ? [] : [{ name: "skills", from: root, to: "", action: "refused", reason: "the skills folder is a link or not a folder" }];
  return readdirSync(root).sort().map(name => importSkillFolder(join(root, name), write));
}

const strings = (value: unknown): string[] => Array.isArray(value) ? value.filter((item): item is string => typeof item === "string").slice(0, 256) : [];

/** Read Claude Code settings files and say what each would mean; never apply any of it. */
export function readSettings(root: string, subfolder?: ".claude"): { settings: ConfigImportReport["settings"]; deny: string[] } {
  const source = subfolder ? join(root, subfolder) : root;
  const settings: { file: string; finding: string }[] = [], deny: string[] = [];
  for (const file of ["settings.json", "settings.local.json"]) {
    let bytes: Buffer | null;
    try { bytes = readContainedOrNull(root, subfolder ? `${subfolder}/${file}` : file, IMPORT_LIMITS.settingsBytes); }
    catch (error) { settings.push({ file, finding: `not read: ${error instanceof Error ? error.message : String(error)}` }); continue; }
    if (bytes === null) continue;
    let parsed: Record<string, unknown>;
    try { parsed = JSON.parse(bytes.toString("utf8")) as Record<string, unknown>; }
    catch { settings.push({ file, finding: "not valid JSON; nothing read" }); continue; }
    const permissions = (parsed.permissions ?? {}) as Record<string, unknown>;
    const allow = strings(permissions.allow);
    if (allow.length > 0) settings.push({ file, finding: `${allow.length} allow rule(s) reported and NOT applied: AMC never loosens its policy from another tool's settings` });
    deny.push(...strings(permissions.deny));
    if (strings(permissions.deny).length + strings(permissions.ask).length > 0) settings.push({ file, finding: `deny and ask rules can come along, each after your yes: amc rules bring ${join(source, file)}` });
    for (const key of ["hooks", "mcpServers", "env", "model", "apiKeyHelper"]) {
      if (parsed[key] !== undefined) settings.push({ file, finding: `${key}: no equivalent applied (set it up in AMC directly if you want it)` });
    }
  }
  if (!subfolder && existsSync(join(source, "config.toml"))) settings.push({ file: "config.toml", finding: "Codex settings found; none mapped (AMC has no equivalent it would apply)" });
  return { settings, deny: [...new Set(deny)] };
}

export function importSkillsAndSettings(sourcePath: string, opts: { readonly write: boolean }): ConfigImportReport {
  const source = resolve(sourcePath);
  if (!lstatSync(source).isDirectory()) throw new Error(`${source} is not a folder`);
  const { settings, deny } = readSettings(source);
  return { source, mode: opts.write ? "write" : "report", skills: importSkills(source, opts.write), settings, denyCandidates: deny };
}
