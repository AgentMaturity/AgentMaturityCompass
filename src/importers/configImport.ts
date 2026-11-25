import { randomBytes } from "node:crypto";
import { existsSync, lstatSync, readdirSync, renameSync, rmSync, type Stats } from "node:fs";
import { join, resolve } from "node:path";
import { resolveAmcHome } from "../credentials/credentialsPaths.js";
import { buildSkillCatalog } from "../skills/skillCatalog.js";
import { skillTreeDigest } from "../skills/skillTree.js";
import { markSkills } from "../skills/skillTrustStore.js";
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
const SKILL_NAME = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/;

/**
 * Review L5: each skill is copied into a fresh folder under `<AMC home>/state`, checked there as a skill, and renamed
 * into `<AMC home>/skills/<name>` only when all of it copied; anything else leaves no partial copy. A linked or broken
 * skill is refused and reported on its own; the others go on.
 */
function copyOne(from: string, name: string, home: string): SkillLine {
  const to = join(home, "skills", name);
  const tempRel = `state/import-${randomBytes(6).toString("hex")}`, temp = join(home, tempRel);
  try {
    markSkills([to], { origin: "imported", from }); // marked first, so a skill that reaches its place is never unmarked
    copyTree(from, home, `${tempRel}/${name}`);
    const parsed = buildSkillCatalog([temp], undefined, { commands: false });
    if (parsed.skills.length !== 1) throw new Error(parsed.problems[0]?.reason ?? "not a readable skill");
    ensureContainedDir(home, "skills");
    if (lstatOrNull(to) !== null) throw new Error("a skill of that name appeared in AMC's home meanwhile");
    renameSync(join(temp, name), to);
    return { name, from, to, action: "copied", treeSha256: skillTreeDigest({ directory: to, digest: parsed.skills[0]!.digest, sourcePath: join(to, "SKILL.md") }) };
  } catch (error) {
    return { name, from, to, action: "refused", reason: error instanceof Error ? error.message : String(error) };
  } finally {
    rmSync(temp, { recursive: true, force: true }); // only this import's own temporary folder
  }
}

function importSkills(source: string, write: boolean): ConfigImportReport["skills"] {
  const home = resolveAmcHome(), root = join(source, "skills");
  if (lstatOrNull(root)?.isDirectory() !== true) return lstatOrNull(root) === null ? [] : [{ name: "skills", from: root, to: "", action: "refused", reason: "the skills folder is a link or not a folder" }];
  return readdirSync(root).sort().map((name): SkillLine => {
    const from = join(root, name), to = join(home, "skills", name), stat = lstatOrNull(from);
    if (stat === null || stat.isSymbolicLink() || !stat.isDirectory()) return { name, from, to: "", action: "refused", reason: "a link or not a folder" };
    if (!SKILL_NAME.test(name) || lstatOrNull(join(from, "SKILL.md"))?.isFile() !== true) return { name, from, to: "", action: "refused", reason: "no SKILL.md, or not a skill name" };
    if (lstatOrNull(to) !== null) return { name, from, to, action: "exists", reason: "a skill of that name is already in AMC's home; nothing was replaced" };
    return write ? copyOne(from, name, home) : { name, from, to, action: "would-copy" };
  });
}

const strings = (value: unknown): string[] => Array.isArray(value) ? value.filter((item): item is string => typeof item === "string").slice(0, 256) : [];

/** Read Claude Code settings files and say what each would mean; never apply any of it. */
function readSettings(source: string): { settings: ConfigImportReport["settings"]; deny: string[] } {
  const settings: { file: string; finding: string }[] = [], deny: string[] = [];
  for (const file of ["settings.json", "settings.local.json"]) {
    let bytes: Buffer | null;
    try { bytes = readContainedOrNull(source, file, IMPORT_LIMITS.settingsBytes); }
    catch (error) { settings.push({ file, finding: `not read: ${error instanceof Error ? error.message : String(error)}` }); continue; }
    if (bytes === null) continue;
    let parsed: Record<string, unknown>;
    try { parsed = JSON.parse(bytes.toString("utf8")) as Record<string, unknown>; }
    catch { settings.push({ file, finding: "not valid JSON; nothing read" }); continue; }
    const permissions = (parsed.permissions ?? {}) as Record<string, unknown>;
    const allow = strings(permissions.allow);
    if (allow.length > 0) settings.push({ file, finding: `${allow.length} allow rule(s) reported and NOT applied: AMC never loosens its policy from another tool's settings` });
    deny.push(...strings(permissions.deny));
    for (const key of ["hooks", "mcpServers", "env", "model", "apiKeyHelper"]) {
      if (parsed[key] !== undefined) settings.push({ file, finding: `${key}: no equivalent applied (set it up in AMC directly if you want it)` });
    }
  }
  if (existsSync(join(source, "config.toml"))) settings.push({ file: "config.toml", finding: "Codex settings found; none mapped (AMC has no equivalent it would apply)" });
  return { settings, deny: [...new Set(deny)] };
}

export function importSkillsAndSettings(sourcePath: string, opts: { readonly write: boolean }): ConfigImportReport {
  const source = resolve(sourcePath);
  if (!lstatSync(source).isDirectory()) throw new Error(`${source} is not a folder`);
  const { settings, deny } = readSettings(source);
  return { source, mode: opts.write ? "write" : "report", skills: importSkills(source, opts.write), settings, denyCandidates: deny };
}
