import { lstatSync, readdirSync, type Stats } from "node:fs";
import { basename, dirname, join } from "node:path";
import type { McpScopeDirs } from "../mcp/mcpScopes.js";
import { admitFolderContent } from "../security/workspaceTrust.js";
import { defaultClaudeHome } from "../skills/skillTiers.js";
import { realSkillPath } from "../skills/skillTrustStore.js";
import { stateRootHome } from "../utils/machineStateRoots.js";
import { cleanLabel } from "../utils/untrustedFence.js";
import { CODEX_ASKS, codexTools } from "./bringCodexTools.js";
import { claudeToolServers, planTool, toolId, toolNamesTaken } from "./bringMcp.js";
import { LINK, PROGRAM_IDS, type BringItem, type BringKind, type BringSource, type ProgramId, type Stays } from "./bringTypes.js";
import { IMPORT_LIMITS } from "./configImport.js";

/**
 * What Claude Code and Codex left on this computer that AMC can copy (docs/NATIVE_SKILLS.md). AMC reads the names in their
 * folders. It opens the file in which Claude Code lists its tool programs, and the file .mcp.json of the open folder once a
 * person trusted that folder, and uses only the lists in them. Nothing here writes, follows a link or starts anything.
 */
interface Part { readonly things: readonly BringSource[]; readonly stays: readonly Stays[] }
/** The folders AMC looks into. They are handed in, so that nothing else decides where it looks. */
export interface BringPlaces { readonly claude: string; readonly codex: string; readonly agents: string; /** The open folder. */ readonly folder?: string }

/** The folder around each by its real path, the rest as it is: a link there is still told as one. */
export function bringPlaces(workspace?: string): BringPlaces {
  const home = realSkillPath(stateRootHome()), claude = defaultClaudeHome();
  return { claude: join(realSkillPath(dirname(claude)), basename(claude)), codex: join(home, ".codex"), agents: join(home, ".agents"), ...(workspace === undefined ? {} : { folder: realSkillPath(workspace) }) };
}

const DEEPEST = 6;
const CLOSED = "AMC could not open it.";
const NOTHING: Part = Object.freeze({ things: [], stays: [] });
const together = (parts: readonly Part[]): Part => ({ things: parts.flatMap(one => one.things), stays: parts.flatMap(one => one.stays) });
const left = (what: string, why: string): Part => ({ things: [], stays: [{ what: cleanLabel(what), why }] });
/** The path below the folder of the program, as a person knows it. */
const below = (rel: string): string => rel.slice(rel.indexOf("/") + 1);

function look(root: string, rel: string): Stats | null {
  try { return lstatSync(join(root, rel), { throwIfNoEntry: false }) ?? null; } catch { return null; }
}

const thing = (kind: BringKind, root: string, rel: string, size: number | null, name = below(rel)): Part =>
  ({ things: [{ item: { id: `${kind}:${rel}`, kind, name: cleanLabel(name), size }, root, rel }], stays: [] });

/** What stands in a folder, in order and without hidden names. A folder that AMC cannot read is told, not passed over. */
function inFolder(root: string, rel: string, each: (rel: string, stat: Stats | null) => Part): Part {
  let names: string[];
  try {
    const stat = lstatSync(join(root, rel), { throwIfNoEntry: false });
    if (stat === undefined) return NOTHING;
    if (!stat.isDirectory()) return stat.isSymbolicLink() ? left(below(rel), LINK) : NOTHING;
    names = readdirSync(join(root, rel)).filter(name => !name.startsWith(".")).sort();
  } catch { return left(below(rel), CLOSED); }
  return together(names.map(name => each(`${rel}/${name}`, look(root, `${rel}/${name}`))));
}

/** The text files of a folder and of the folders in it. */
function texts(kind: BringKind, root: string, rel: string, nameOf: (rel: string) => string = below, depth = 1): Part {
  return inFolder(root, rel, (path, stat) => {
    if (stat?.isDirectory() === true) return depth < DEEPEST ? texts(kind, root, path, nameOf, depth + 1) : left(below(path), `AMC looks ${DEEPEST} folders deep.`);
    if (path.endsWith(".md")) return thing(kind, root, path, stat?.isFile() === true ? stat.size : null, nameOf(path));
    return stat?.isSymbolicLink() === true ? left(below(path), LINK) : NOTHING;
  });
}

function oneText(kind: BringKind, root: string, rel: string): Part {
  const stat = look(root, rel);
  return stat === null ? NOTHING : thing(kind, root, rel, stat.isFile() ? stat.size : null);
}

/** The bytes in a folder, or null when it holds more than AMC takes or cannot be read. */
function folderSize(folder: string): number | null {
  let bytes = 0, seen = 0;
  try {
    for (const waiting = [folder]; waiting.length > 0;) {
      const at = waiting.pop()!;
      for (const entry of readdirSync(at, { withFileTypes: true })) {
        if (++seen > IMPORT_LIMITS.files) return null;
        if (entry.isDirectory()) waiting.push(join(at, entry.name)); else bytes += lstatSync(join(at, entry.name)).size;
      }
    }
  } catch { return null; }
  return bytes;
}

const skills = (root: string, rel: string): Part => inFolder(root, rel, (path, stat) => {
  if (stat?.isSymbolicLink() === true) return thing("skill", root, path, null, basename(path));
  const isSkill = stat?.isDirectory() === true && look(root, `${path}/SKILL.md`) !== null;
  return isSkill ? thing("skill", root, path, folderSize(join(root, path)), basename(path)) : NOTHING;
});

type Tool = Pick<BringSource, "entry" | "here" | "notes" | "literal">;
const listed = (root: string, rel: string, tools: ReadonlyMap<string, Tool>, before = "tool"): BringSource[] =>
  [...tools].map(([name, tool]) => ({ item: { id: `${before}:${name}`, kind: "tool", name: cleanLabel(name), size: null }, root, rel, ...tool }));

/** `open` is the open folder. Its own ones come first, because they win over others with the same name in Claude Code too. */
function tools(root: string, rel: string, open: string | undefined, all: "for all" | "for this folder"): Part {
  if (look(root, rel) === null) return NOTHING;
  try {
    const { servers, here, ofProjects } = claudeToolServers(root, rel, open);
    const entries = (found: ReadonlyMap<string, unknown>, own: boolean) => new Map([...found].map(([name, entry]) => [name, { entry, ...(own ? { here: true as const } : {}) }]));
    return { things: [...listed(root, rel, entries(here, true), "tool-here"), ...listed(root, rel, entries(servers, all === "for this folder"))],
      stays: ofProjects === 0 ? [] : [{ what: ofProjects === 1 ? "1 tool program of another folder" : `${ofProjects} tool programs of other folders`, why: "Open AMC in that folder to copy it there." }] };
  } catch { return left("Tool programs", `AMC could not read the file ${basename(rel)}, which names them.`); }
}

/** `git/undo.md` is started with `/git:undo`. */
const commandName = (rel: string): string => rel.split("/").slice(2).join(":").replace(/\.md$/, "");

function inClaudeCode({ claude, folder }: BringPlaces): Part {
  const root = dirname(claude), top = basename(claude);
  return together([
    oneText("instructions", root, `${top}/CLAUDE.md`), texts("instructions", root, `${top}/rules`),
    skills(root, `${top}/skills`), texts("command", root, `${top}/commands`, commandName),
    // Beside its folder, or inside it when the folder has another name.
    tools(root, top === ".claude" ? ".claude.json" : `${top}/.claude.json`, folder, "for all"),
    inFolder(root, `${top}/projects`, (path, stat) => stat?.isDirectory() === true ? texts("note", root, `${path}/memory`) : NOTHING),
    ...([["agents", "Sub-agents", "Copy them in the settings: Helpers and schedules, Kinds of helper, From Claude Code."], ["plugins", "Plugins", "AMC does not copy them yet."]] as const)
      .map(([folder, what, why]) => look(root, `${top}/${folder}`) === null ? NOTHING : left(what, why))
  ]);
}

function inCodex({ codex, agents }: BringPlaces): Part {
  const root = dirname(codex), top = basename(codex), instead = `${top}/AGENTS.override.md`, settings = `${top}/config.toml`, asked = codexTools(codex);
  return together([
    // Codex reads only the first of the two.
    oneText("instructions", root, look(root, instead) === null ? `${top}/AGENTS.md` : instead),
    look(dirname(agents), basename(agents))?.isSymbolicLink() ? left(basename(agents), LINK) : skills(dirname(agents), `${basename(agents)}/skills`),
    skills(root, `${top}/skills`),
    texts("command", root, `${top}/prompts`, commandName),
    texts("note", root, `${top}/memories`), texts("note", root, `${top}/memories_v2`),
    look(root, settings) === null ? NOTHING : asked === null ? left("Tool programs", "Codex keeps them in a kind of file that AMC does not read. Ask Codex for its list first.")
      : { things: listed(root, settings, asked), stays: [] }
  ]);
}

/** The tool programs that a project brings for everybody who works on it. The file is somebody else's until a person trusted the folder. */
function inOpenFolder({ folder }: Pick<BringPlaces, "folder">): Part | null {
  if (folder === undefined || look(folder, ".mcp.json") === null) return null;
  if (!admitFolderContent(folder).loaded) return left("Tool programs in .mcp.json", "AMC opens this file after you trust the folder. In a terminal, type amc trust workspace.");
  return tools(folder, ".mcp.json", undefined, "for this folder");
}

/** How many tool programs of the open folder's .mcp.json could still come along. Null: the file is there, and AMC has not read it. */
export function folderToolsToBring(workspace: string, dirs: McpScopeDirs): number | null {
  const found = inOpenFolder({ folder: realSkillPath(workspace) });
  if (found === null) return 0;
  const taken = toolNamesTaken(dirs);
  return found.things.length === 0 && found.stays.length > 0 ? null : found.things.filter(one => planTool(one, toolId(one.item.name), taken).copy !== null).length;
}

const PROGRAMS: Readonly<Record<ProgramId, { readonly name: string; readonly folder: keyof BringPlaces; readonly things: (places: BringPlaces) => Part | null }>> = {
  "claude-code": { name: "Claude Code", folder: "claude", things: inClaudeCode },
  codex: { name: "Codex", folder: "codex", things: inCodex },
  folder: { name: "This folder", folder: "folder", things: inOpenFolder }
};

/** What AMC never copies, whatever it found. It is said each time: with what is there, with a preview and with a copy. */
const neverComes = (id: ProgramId, name: string): readonly Stays[] => [
  // A folder has no sign-ins and no hooks of its own in this file.
  { what: "Keys and sign-ins", why: "AMC copies no sign-in, and leaves out what it recognizes as a key. Read each text and start command before you copy it. In AMC, sign in again and add each key again." },
  ...(id === "folder" ? [] : [
  { what: "Hooks", why: "They start programs on their own. The page Hooks shows each one, and you decide there." },
  { what: "What it starts by itself", why: `Programs that ${name} starts by itself, like a status line, stay there. AMC starts nothing while it copies.` },
  { what: "Allow rules", why: `They let ${name} act without asking you. In AMC you decide again.` },
  { what: "Old chats", why: "They have a page of their own, Old chats. You choose the files there." }])
];

/** One program with everything in it that AMC could copy, or null when it is not on this computer. */
export function lookInto(id: ProgramId, places: BringPlaces): { readonly name: string } & Part | null {
  const { name, folder, things: thingsIn } = PROGRAMS[id], place = places[folder];
  if (place === undefined) return null;
  const stat = look(dirname(place), basename(place));
  if (stat?.isSymbolicLink() === true) return { name, ...left(`Everything in ${basename(place)}`, LINK) };
  if (stat?.isDirectory() !== true) return null;
  const found = thingsIn(places);
  return found === null ? null : { name, things: found.things, stays: [...neverComes(id, name), ...found.stays] };
}

interface FoundProgram { readonly id: ProgramId; readonly name: string; readonly items: readonly BringItem[]; readonly stays: readonly Stays[];
  /** Its tool programs come only after it was asked for them. This is what a person reads before that. */
  readonly asks: string | null; readonly asked: boolean }

export function findPrograms(places: BringPlaces): FoundProgram[] {
  return PROGRAM_IDS.flatMap(id => {
    const found = lookInto(id, places);
    if (found === null) return [];
    const asks = id === "codex" && look(places.codex, "config.toml") !== null ? CODEX_ASKS : null;
    return [{ id, name: found.name, items: found.things.map(one => one.item), stays: found.stays, asks, asked: asks !== null && codexTools(places.codex) !== null }];
  });
}
