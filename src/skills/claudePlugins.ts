import { isAbsolute, join, normalize, sep } from "node:path";
import { listContainedDir, readContainedOrNull } from "../utils/containedFs.js";
import { sha256Hex } from "../utils/hash.js";
import { assertNoDuplicateJsonKeys } from "../utils/json.js";
import type { AddedPlugin } from "./skillTrustStore.js";

/**
 * HP-30: a Claude Code plugin folder (`.claude-plugin/plugin.json`), read so its skills are discovered under the same
 * tiers as any other skill (src/skills/skillTiers.ts), named `<plugin>:<skill>`. The command files in its folder
 * `commands` load the same way. Its hooks, MCP servers and agents are LISTED, never started or loaded, in this release.
 *
 * Reading is bounded (64 KiB manifest, 16 skill paths) and contained: the manifest is read without following a link, a
 * skill path must be relative and stay inside the plugin folder, and the catalog itself refuses a symbolic-link root.
 * Nothing in the folder is executed. A plugin is added from a local folder, or fetched at one pinned commit over https
 * (src/skills/pluginGitFetch.ts) into AMC's home and then read here like a local folder.
 */
const PLUGIN_MANIFEST = ".claude-plugin/plugin.json";
const PLUGIN_NAME = /^[a-z0-9][a-z0-9_-]{0,63}$/;

export interface ClaudePluginManifest {
  readonly name: string;
  readonly manifestSha256: string;
  readonly skillPaths: readonly string[];
  /** Does AMC read its folder `commands`? Not when the manifest names other places for them: Claude Code then leaves that folder out too. */
  readonly readsCommands: boolean;
  /** What the plugin brings that AMC does not activate, named in the manifest or standing in the usual place: each kind with how many entries (1 for a path). */
  readonly notActivated: readonly { readonly kind: "hooks" | "mcpServers" | "commands" | "agents"; readonly count: number }[];
}

const count = (value: unknown): number => value === undefined || value === null ? 0
  : Array.isArray(value) ? value.length : typeof value === "object" ? Object.keys(value).length : 1;

/** A relative path inside the plugin folder, or null for one that is absolute or climbs out. */
function containedRel(value: unknown): string | null {
  if (typeof value !== "string" || value.length === 0 || value.length > 512 || isAbsolute(value)) return null;
  const rel = normalize(value);
  return rel === ".." || rel.startsWith(`..${sep}`) || rel.includes("\0") ? null : rel;
}

/** How many hooks, tool servers or helpers stand where Claude Code looks without being told. A file that cannot be read counts as one. */
function inUsualPlace(root: string, kind: "hooks" | "mcpServers" | "commands" | "agents", declared: unknown): number {
  try {
    if (kind === "commands") return 0; // the folder `commands` is read with the skills
    if (kind === "agents") return declared === undefined ? listContainedDir(root, "agents").filter(name => name.endsWith(".md")).length : 0;
    const bytes = readContainedOrNull(root, kind === "hooks" ? "hooks/hooks.json" : ".mcp.json", 256 * 1024);
    if (bytes === null) return 0;
    const file = JSON.parse(bytes.toString("utf8")) as Record<string, unknown> | null;
    return count(file?.[kind] ?? file);
  } catch { return 1; }
}

/** Read and check one plugin folder's manifest. Throws with plain words when it cannot be used. */
export function readClaudePluginManifest(root: string): ClaudePluginManifest {
  const bytes = readContainedOrNull(root, PLUGIN_MANIFEST, 64 * 1024);
  if (bytes === null) throw new Error(`no ${PLUGIN_MANIFEST} in that folder, so it is not a Claude Code plugin`);
  let raw: unknown;
  // Review L9: a repeated key is refused, so the manifest a person reads is the one AMC reads.
  try { const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes); assertNoDuplicateJsonKeys(text); raw = JSON.parse(text); }
  catch (error) { throw new Error(`${PLUGIN_MANIFEST} is not valid JSON (${error instanceof Error ? error.message : "parse error"})`); }
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) throw new Error(`${PLUGIN_MANIFEST} must be a JSON object`);
  const manifest = raw as Record<string, unknown>;
  if (typeof manifest.name !== "string" || !PLUGIN_NAME.test(manifest.name)) throw new Error(`${PLUGIN_MANIFEST} needs a name of lowercase letters, digits, - or _ (at most 64)`);
  const declared = manifest.skills === undefined ? ["skills"] : Array.isArray(manifest.skills) ? manifest.skills : [manifest.skills];
  if (declared.length > 16) throw new Error(`${PLUGIN_MANIFEST} lists more than 16 skill paths`);
  const skillPaths = declared.map(containedRel);
  if (skillPaths.some(path => path === null)) throw new Error(`${PLUGIN_MANIFEST} names a skill path that is absolute or outside the plugin folder`);
  const notActivated = (["hooks", "mcpServers", "commands", "agents"] as const).map(kind => ({ kind, count: count(manifest[kind]) + inUsualPlace(root, kind, manifest[kind]) })).filter(one => one.count > 0);
  return { name: manifest.name, manifestSha256: sha256Hex(bytes), skillPaths: skillPaths as string[], readsCommands: manifest.commands === undefined, notActivated };
}

/** An added plugin as it stands on the disk now. One whose manifest is another than the one a person added is `changed`, and nothing of it loads. */
export function pluginNow(plugin: AddedPlugin): { readonly state: "same"; readonly manifest: ClaudePluginManifest } | { readonly state: "changed" | "unreadable"; readonly why: string } {
  let manifest: ClaudePluginManifest;
  try { manifest = readClaudePluginManifest(plugin.root); } catch (error) { return { state: "unreadable", why: error instanceof Error ? error.message : String(error) }; }
  return manifest.manifestSha256 === plugin.manifestSha256 && manifest.name === plugin.name ? { state: "same", manifest }
    : { state: "changed", why: "its manifest changed since it was added; a person adds it again with amc skills add-plugin" };
}

export interface PluginSkillLayer { readonly root: string; readonly namespace: string; readonly source?: string;
  /** Its command files, which stand in the folder `commands` beside `root`, and nothing else. */
  readonly commands?: "only" }

/** The skill and command folders of the added plugins, each with its plugin's name as the namespace. A plugin whose manifest changed or vanished contributes none. */
export function pluginSkillLayers(plugins: readonly AddedPlugin[]): PluginSkillLayer[] {
  return plugins.flatMap(plugin => {
    const now = pluginNow(plugin);
    if (now.state !== "same") { process.stderr.write(`AMC did not read plugin ${plugin.name}: ${now.why}\n`); return []; }
    const more = { namespace: plugin.name, ...(plugin.source === undefined ? {} : { source: `${plugin.source.url} at ${plugin.source.commit}` }) };
    return [...(now.manifest.readsCommands ? [{ root: join(plugin.root, "skills"), commands: "only" as const, ...more }] : []),
      ...now.manifest.skillPaths.map(rel => ({ root: join(plugin.root, rel), ...more }))];
  });
}
