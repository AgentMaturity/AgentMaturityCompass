import { lstatSync, readdirSync, realpathSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { resolveAmcHome } from "../credentials/credentialsPaths.js";
import { buildSkillCatalog } from "./skillCatalog.js";
import { skillTreeDigest } from "./skillTree.js";
import { readSkillTrust, realSkillPath } from "./skillTrustStore.js";
import { defaultClaudeHome, sharedAgentsFolder } from "./skillTiers.js";
import { pluginSkillLayers } from "./claudePlugins.js";

/**
 * HP-29 review M3: every skill root a session must watch, not only the ones it loads. A bounded walk of the workspace
 * tree finds each `.amc`, `.agents` or `.claude` folder (any letter case) holding `skills` or `commands`, and each
 * `.claude-plugin` folder (its parent's `skills`); it never follows a link and skips `node_modules`, `.git` and common
 * build output. The home roots are added: AMC's home, a `--credentials-home` folder, `~/.agents`, `~/.claude`, and added
 * plugins.
 * Limits: depth 8, 4,000 folders, 2,048 skills; past one the walk stops and says so (`capped`).
 */
const WALK = Object.freeze({ depth: 8, dirs: 4000, skills: 2048 });
const SKIP = new Set(["node_modules", ".git", "dist", "build", "out", "target", "coverage", ".next", ".venv", "venv", "__pycache__", "vendor", ".cache"]);
const PARENTS = new Set([".amc", ".agents", ".claude"]);

interface WatchedSkill { readonly name: string; readonly root: string; readonly sourcePath: string; readonly digest: string }
export interface SkillSnapshot { readonly skills: ReadonlyMap<string, WatchedSkill>; readonly roots: readonly string[]; readonly capped: boolean }
/** `commands`: read them with the skills, not at all, or alone. Those of Claude Code are read apart, as when they load (./skillTiers.ts). */
interface Root { readonly path: string; readonly commands: boolean | "only" }
const claudeRoot = (path: string, inner: string): Root => ({ path, commands: inner.toLowerCase() === "commands" ? "only" : false });
/** A root by its path alone, for the second look at the roots of the first one. */
const rootAt = (path: string, env: NodeJS.ProcessEnv): Root =>
  /[\\/]\.claude(?:[\\/]|$)/i.test(path) || dirname(path) === defaultClaudeHome(env) ? claudeRoot(path, basename(path)) : { path, commands: !/\.claude/i.test(path) };

// An unreadable folder holds no skill AMC could load either (the catalog reads through the same calls), so it adds nothing.
const entriesOf = (dir: string): string[] => { try { return readdirSync(dir); } catch { return []; } };
const isDir = (path: string): boolean => { try { return lstatSync(path).isDirectory(); } catch { return false; } };

/** The roots in the workspace's ancestors up to the Git root (the chain AMC's own discovery reads), at most 64 levels. */
function ancestorRoots(workspace: string): Root[] {
  const roots: Root[] = [];
  if (entriesOf(workspace).includes(".git")) return roots;
  let dir = dirname(workspace);
  for (let depth = 0; depth < 64 && dir !== dirname(dir); depth++, dir = dirname(dir)) {
    for (const parent of [".amc", ".agents", ".claude"]) for (const inner of ["skills", "commands"]) {
      const path = join(dir, parent, inner);
      if (isDir(path)) roots.push(parent === ".claude" ? claudeRoot(path, inner) : { path, commands: true });
    }
    if (entriesOf(dir).includes(".git")) return roots;
  }
  return []; // without a Git root above, AMC's own discovery reads no ancestor either
}

/** The skill roots under `workspace`, found by name, bounded. */
function walkRoots(workspace: string): { roots: Root[]; capped: boolean } {
  const roots: Root[] = [];
  let seen = 0, capped = false;
  const queue: { dir: string; depth: number }[] = [{ dir: workspace, depth: 0 }];
  while (queue.length > 0) {
    const { dir, depth } = queue.shift()!;
    if (++seen > WALK.dirs) { capped = true; break; }
    for (const name of entriesOf(dir)) {
      const path = join(dir, name), lower = name.toLowerCase();
      if (!isDir(path)) continue;
      if (PARENTS.has(lower)) {
        for (const inner of entriesOf(path)) if (["skills", "commands"].includes(inner.toLowerCase())) roots.push(lower === ".claude" ? claudeRoot(join(path, inner), inner) : { path: join(path, inner), commands: true });
        continue;
      }
      if (lower === ".claude-plugin") { roots.push({ path: join(dir, "skills"), commands: false }); continue; }
      if (SKIP.has(lower)) continue;
      if (depth + 1 > WALK.depth) { capped = true; continue; }
      queue.push({ dir: path, depth: depth + 1 });
    }
  }
  return { roots, capped };
}

function homeRoots(credentialsHome: string | undefined, env: NodeJS.ProcessEnv): Root[] {
  const store = readSkillTrust({ env });
  const plugins = store === "corrupt" ? [] : pluginSkillLayers(store.plugins);
  const homes = [resolveAmcHome({ env }), ...(credentialsHome === undefined ? [] : [credentialsHome])];
  // By real path, as `workspaceSkillRoots` names a home: one reached through a link would otherwise look new in every session.
  return [...homes.map(home => ({ path: join(realSkillPath(home), "skills"), commands: true })),
    { path: sharedAgentsFolder("skills"), commands: false }, ...["skills", "commands"].map(inner => claudeRoot(join(defaultClaudeHome(env), inner), inner)),
    // One that is switched off is watched too: switched on during a chat, its skills would otherwise look written by that chat.
    ...plugins.map(layer => ({ path: layer.root, commands: layer.commands ?? false }))];
}

/** What every watched skill looks like now, keyed by real path. A walk (`full`) also looks for new roots. */
export function snapshotSkills(workspace: string, opts: { readonly credentialsHome?: string; readonly env?: NodeJS.ProcessEnv; readonly roots?: readonly string[]; readonly extraRoots?: readonly string[] }): SkillSnapshot {
  const env = opts.env ?? process.env;
  let real: string; try { real = realpathSync(workspace); } catch { real = workspace; }
  const walked = opts.roots === undefined ? walkRoots(real) : { roots: opts.roots.map(path => rootAt(path, env)), capped: false };
  const roots = [...walked.roots, ...(opts.roots === undefined ? [...ancestorRoots(real), ...homeRoots(opts.credentialsHome, env),
    ...(opts.extraRoots ?? []).map(path => rootAt(path, env))] : [])];
  const skills = new Map<string, WatchedSkill>();
  let capped = walked.capped;
  for (const root of roots) {
    const catalog = buildSkillCatalog([root.path], undefined, root.commands === true ? {} : { commands: root.commands });
    for (const skill of catalog.skills) {
      if (skills.size >= WALK.skills) { capped = true; break; }
      const tree = skillTreeDigest(skill);
      skills.set(realSkillPath(skill.directory ?? skill.sourcePath), { name: skill.name, root: root.path, sourcePath: skill.sourcePath, digest: tree ?? `md:${skill.digest}` });
    }
  }
  return { skills, roots: roots.map(root => root.path), capped };
}

/** The current digest of one skill as the snapshot keys it. */
export function watchedDigest(skill: { readonly directory?: string; readonly digest: string; readonly sourcePath: string }): string {
  return skillTreeDigest(skill) ?? `md:${skill.digest}`;
}
