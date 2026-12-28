import { lstatSync } from "node:fs";
import { isAbsolute, join, posix, sep } from "node:path";
import { readClaudePluginManifest } from "../skills/claudePlugins.js";
import { readSkillTrust, realSkillPath } from "../skills/skillTrustStore.js";
import { readContainedOrNull } from "../utils/containedFs.js";
import { cleanLabel } from "../utils/untrustedFence.js";
import { fieldsOf, type Fields } from "./bringMcp.js";
import type { BringSource, Stays } from "./bringTypes.js";

/**
 * The tool programs in the plugins that Claude Code installed on this computer (docs/NATIVE_SKILLS.md). AMC reads the list
 * that Claude Code keeps of its plugins, and in the folder of each one the files that name tool programs. It opens no
 * folder outside the one of Claude Code, follows no link and starts nothing.
 */
interface Found { readonly things: readonly BringSource[]; readonly stays: readonly Stays[] }
const LIST_BYTES = 4 * 1024 * 1024, FILE_BYTES = 256 * 1024;

function readFields(folder: string, rel: string, most: number): Fields | null {
  const bytes = readContainedOrNull(folder, rel, most);
  return bytes === null ? null : fieldsOf(JSON.parse(bytes.toString("utf8")));
}

/** By their names in the plugin: the file .mcp.json first, then what the manifest names. The last one of a name counts, as in Claude Code. Throws when a file is no readable JSON. */
function toolsOf(folder: string): { readonly servers: ReadonlyMap<string, unknown>; /** Does one come as a package? */ readonly packed: boolean } {
  // A file of a plugin names them with the key mcpServers around them, or without it.
  const inFile = (rel: string): [string, unknown][] => { const file = readFields(folder, rel, FILE_BYTES) ?? {}; return Object.entries(fieldsOf(file.mcpServers ?? file)); };
  const named = [readFields(folder, ".claude-plugin/plugin.json", FILE_BYTES)?.mcpServers ?? []].flat(), isFile = (one: unknown): one is string => typeof one === "string" && one.endsWith(".json");
  return { servers: new Map([...inFile(".mcp.json"), ...named.flatMap(one => isFile(one) ? inFile(posix.normalize(one)) : Object.entries(fieldsOf(one)))]),
    packed: named.some(one => typeof one === "string" && !isFile(one)) };
}

/** A folder as a person types it into a terminal. Without the signs that mean something to a shell or that nobody sees: then only "its folder". */
const typed = (folder: string): string => !/^[\p{L}\p{M}\p{N} @%+=:,._/~-]+$/u.test(folder) ? "<its folder>" : folder.includes(" ") ? `"${folder}"` : folder;

/** AMC takes the skills and commands of a plugin after a person typed the command for it. A plugin without a manifest cannot come that way. */
function itsSkills(name: string, folder: string, added: ReadonlySet<string>): readonly Stays[] {
  if (added.has(folder)) return [];
  try {
    const { skillPaths, readsCommands } = readClaudePluginManifest(folder);
    return [...skillPaths, ...(readsCommands ? ["commands"] : [])].some(rel => lstatSync(join(folder, rel), { throwIfNoEntry: false }) !== undefined)
      ? [{ what: `Skills and commands of the plugin ${name}`, why: `To use them in AMC, type in a terminal: amc skills add-plugin ${typed(folder)}` }] : [];
  } catch { return []; }
}

/** `rel` is the folder of the plugins below `root`, and `open` the open folder. A plugin that a person installed for the open folder alone comes first, and is copied for this folder alone. */
export function pluginTools(root: string, rel: string, open: string | undefined): Found {
  const list = `${rel}/installed_plugins.json`;
  let plugins: Fields;
  try { plugins = fieldsOf(readFields(root, list, LIST_BYTES)?.plugins); } catch { return { things: [], stays: [{ what: "Tool programs of plugins", why: "AMC could not read the list of the plugins." }] }; }
  const own = realSkillPath(join(root, rel)) + sep, store = readSkillTrust(), added = new Set(store === "corrupt" ? [] : store.plugins.map(one => one.root));
  const installs = Object.entries(plugins).flatMap(([key, value]) => [value].flat().map(fieldsOf).map(({ installPath, projectPath }) => ({
    key, name: cleanLabel(key.replace(/@[^@]*$/, "")), folder: typeof installPath === "string" && isAbsolute(installPath) ? realSkillPath(installPath) : "",
    place: typeof projectPath !== "string" ? "all" : open !== undefined && isAbsolute(projectPath) && realSkillPath(projectPath) === open ? "here" : "other" })));
  const parts = [...installs.filter(one => one.place === "here"), ...installs.filter(one => one.place === "all")].map(({ key, name, folder, place }): Found => {
    const what = `Tool programs of the plugin ${name}`;
    if (!folder.startsWith(own)) return { things: [], stays: [{ what, why: "The plugin lies outside the folder of Claude Code, so AMC does not open it." }] };
    try {
      if (!lstatSync(folder).isDirectory()) throw new Error("no folder");
      const { servers, packed } = toolsOf(folder), notes = [`From the plugin ${name} of Claude Code.`];
      return { things: [...servers].map(([tool, entry]) => ({ item: { id: `tool-plugin:${place}:${key}:${tool}`, kind: "tool", name: cleanLabel(tool), size: null }, root, rel: list, entry, plugin: folder, notes, ...(place === "here" ? { here: true as const } : {}) })),
        stays: [...(packed ? [{ what: `A packed tool program of the plugin ${name}`, why: "AMC does not open packages (.mcpb or .dxt)." }] : []), ...itsSkills(name, folder, added)] };
    } catch { return { things: [], stays: [{ what, why: "AMC could not read the files that name them." }] }; }
  });
  return { things: parts.flatMap(one => one.things), stays: [...parts.flatMap(one => one.stays),
    ...(installs.some(one => one.place === "other") ? [{ what: "Tool programs of plugins of other folders", why: "Open AMC in that folder to copy them there." }] : [])] };
}
