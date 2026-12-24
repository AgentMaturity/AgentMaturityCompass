import { lstatSync, readdirSync, type Stats } from "node:fs";
import { basename, dirname, join } from "node:path";
import { defaultClaudeHome } from "../skills/skillTiers.js";
import { realSkillPath } from "../skills/skillTrustStore.js";
import { stateRootHome } from "../utils/machineStateRoots.js";
import { cleanLabel } from "../utils/untrustedFence.js";
import { claudeToolServers } from "./bringMcp.js";
import { LINK, PROGRAM_IDS, type BringItem, type BringKind, type BringSource, type ProgramId, type Stays } from "./bringTypes.js";
import { IMPORT_LIMITS } from "./configImport.js";

/**
 * What Claude Code and Codex left on this computer that AMC can copy (docs/NATIVE_SKILLS.md). AMC reads the names in their
 * folders. It opens one file, in which Claude Code lists its tool programs, and uses only that list. Nothing here writes,
 * follows a link or starts anything.
 */
interface Part { readonly things: readonly BringSource[]; readonly stays: readonly Stays[] }
/** The folders AMC looks into. They are handed in, so that nothing else decides where it looks. */
export interface BringPlaces { readonly claude: string; readonly codex: string; readonly agents: string }

/** The folder around each by its real path, the rest as it is: a link there is still told as one. */
export function bringPlaces(): BringPlaces {
  const home = realSkillPath(stateRootHome()), claude = defaultClaudeHome();
  return { claude: join(realSkillPath(dirname(claude)), basename(claude)), codex: join(home, ".codex"), agents: join(home, ".agents") };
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

function tools(root: string, rel: string): Part {
  if (look(root, rel) === null) return NOTHING;
  try {
    const { servers, ofProjects } = claudeToolServers(root, rel);
    return { things: [...servers].map(([name, entry]) => ({ item: { id: `tool:${name}`, kind: "tool", name: cleanLabel(name), size: null }, root, rel, entry })),
      stays: ofProjects === 0 ? [] : [{ what: ofProjects === 1 ? "1 tool program of a single project" : `${ofProjects} tool programs of single projects`, why: "AMC copies only the ones that Claude Code uses in every project." }] };
  } catch { return left("Tool programs", `AMC could not read the file ${basename(rel)}, which names them.`); }
}

/** `git/undo.md` is started with `/git:undo`. */
const commandName = (rel: string): string => rel.split("/").slice(2).join(":").replace(/\.md$/, "");

function inClaudeCode({ claude }: BringPlaces): Part {
  const root = dirname(claude), top = basename(claude);
  return together([
    oneText("instructions", root, `${top}/CLAUDE.md`), texts("instructions", root, `${top}/rules`),
    skills(root, `${top}/skills`), texts("command", root, `${top}/commands`, commandName),
    // Beside its folder, or inside it when the folder has another name.
    tools(root, top === ".claude" ? ".claude.json" : `${top}/.claude.json`),
    inFolder(root, `${top}/projects`, (path, stat) => stat?.isDirectory() === true ? texts("note", root, `${path}/memory`) : NOTHING),
    ...([["agents", "Sub-agents", "Copy them in the settings: Helpers and schedules, Kinds of helper, From Claude Code."], ["plugins", "Plugins", "AMC does not copy them yet."]] as const)
      .map(([folder, what, why]) => look(root, `${top}/${folder}`) === null ? NOTHING : left(what, why))
  ]);
}

function inCodex({ codex, agents }: BringPlaces): Part {
  const root = dirname(codex), top = basename(codex), instead = `${top}/AGENTS.override.md`;
  return together([
    // Codex reads only the first of the two.
    oneText("instructions", root, look(root, instead) === null ? `${top}/AGENTS.md` : instead),
    look(dirname(agents), basename(agents))?.isSymbolicLink() ? left(basename(agents), LINK) : skills(dirname(agents), `${basename(agents)}/skills`),
    skills(root, `${top}/skills`),
    texts("command", root, `${top}/prompts`, commandName),
    texts("note", root, `${top}/memories`), texts("note", root, `${top}/memories_v2`),
    look(root, `${top}/config.toml`) === null ? NOTHING
      : left("Tool programs", "Codex names them in config.toml. AMC cannot read that kind of file yet and did not open it. Add each one again with amc mcp add.")
  ]);
}

const PROGRAMS: Readonly<Record<ProgramId, { readonly name: string; readonly folder: keyof BringPlaces; readonly things: (places: BringPlaces) => Part }>> = {
  "claude-code": { name: "Claude Code", folder: "claude", things: inClaudeCode },
  codex: { name: "Codex", folder: "codex", things: inCodex }
};

/** What AMC never copies, whatever it found. It is said each time: with what is there, with a preview and with a copy. */
const neverComes = (name: string): readonly Stays[] => [
  { what: "Keys and sign-ins", why: "AMC copies no sign-in, and leaves out what it recognizes as a key. Read each text and start command before you copy it. In AMC, sign in again and add each key again." },
  { what: "Hooks", why: "They start programs on their own. The page Hooks shows each one, and you decide there." },
  { what: "What it starts by itself", why: `Programs that ${name} starts by itself, like a status line, stay there. AMC starts nothing while it copies.` },
  { what: "Allow rules", why: `They let ${name} act without asking you. In AMC you decide again.` },
  { what: "Old chats", why: "They have a page of their own, Old chats. You choose the files there." }
];

/** One program with everything in it that AMC could copy, or null when it is not on this computer. */
export function lookInto(id: ProgramId, places: BringPlaces): { readonly name: string } & Part | null {
  const { name, folder, things: thingsIn } = PROGRAMS[id], place = places[folder], stat = look(dirname(place), basename(place));
  if (stat?.isSymbolicLink() === true) return { name, ...left(`Everything in ${basename(place)}`, LINK) };
  if (stat?.isDirectory() !== true) return null;
  const { things, stays } = thingsIn(places);
  return { name, things, stays: [...neverComes(name), ...stays] };
}

interface FoundProgram { readonly id: ProgramId; readonly name: string; readonly items: readonly BringItem[]; readonly stays: readonly Stays[] }

export function findPrograms(places: BringPlaces): FoundProgram[] {
  return PROGRAM_IDS.flatMap(id => {
    const found = lookInto(id, places);
    return found === null ? [] : [{ id, name: found.name, items: found.things.map(one => one.item), stays: found.stays }];
  });
}
