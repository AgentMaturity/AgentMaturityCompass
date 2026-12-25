import { join } from "node:path";
import { resolveAmcHome } from "../credentials/credentialsPaths.js";
import { getMode } from "../mode/mode.js";
import { StepRefusal } from "../studio/localOwner.js";
import { cleanLabel } from "../utils/untrustedFence.js";
import { agentMarker } from "../vault/operatorContext.js";
import { pluginNow, pluginSkillLayers, readClaudePluginManifest, type ClaudePluginManifest } from "./claudePlugins.js";
import { changedSince, type ChangedFile, type FetchedPlugin, type GitPluginSource } from "./pluginGitFetch.js";
import { buildSkillCatalog } from "./skillCatalog.js";
import { listSkillsForPage } from "./skillDesk.js";
import { isPluginOff, readSkillSwitches, SKILL_SWITCHES_REL, switchPlugin } from "./skillSwitches.js";
import { setPluginAside } from "./skillsRemoved.js";
import { forgetPlugin, readSkillTrust, recordAddedPlugin, SKILL_TRUST_REL, type AddedPlugin } from "./skillTrustStore.js";

/**
 * The plugins of Claude Code that a person added, for the page Add-ons (src/api/pluginAddons.ts) and the terminal
 * (src/cli-skills-commands.ts): what each one brings, whether it works, and the steps off, on, remove and add. A step is
 * planned first, reading only. The caller asks for the password and writes the signed row before it runs the step.
 */
export interface AddonStep { readonly row: { readonly auditType: string; readonly payload: Record<string, unknown> }; readonly run: () => void }
export interface PluginCard {
  readonly name: string;
  /** `changed`: its manifest is another one than on the day it was added. `gone`: AMC cannot read its folder. */
  readonly state: "on" | "off" | "changed" | "gone";
  /** Null for one from a folder of this computer. */
  readonly address: string | null;
  readonly version: string | null;
  /** The branch or tag that a person named, or "". */
  readonly ref: string;
  readonly folder: string;
  readonly addedAt: string;
  /** Of the manifest that a person added. */
  readonly mark: string;
  /** Skills that work, that wait for a person, and that AMC refuses. */
  readonly work: number;
  readonly wait: number;
  readonly refused: number;
  /** What it brings and AMC does not start, as a sentence. Empty when there is nothing. */
  readonly leaves: string;
}
export const NOTHING = "Nothing was changed.";
const refuse = (code: string, words: string): StepRefusal => new StepRefusal(409, code, `${words} ${NOTHING}`);

export function refuseAddonDecisions(workspace: string): void {
  if (agentMarker() !== null) throw new StepRefusal(403, "AGENT_REFUSED", `An AI agent started AMC here, and an agent cannot decide about add-ons. Start AMC yourself, in your own terminal. ${NOTHING}`);
  if (getMode(workspace) === "agent") throw new StepRefusal(403, "AGENT_REFUSED", `This workspace is in agent mode, so nobody can decide about add-ons here. ${NOTHING}`);
  if (process.env.AMC_NO_SIGN === "1") throw new StepRefusal(409, "ADDON_NO_SIGNING", "AMC runs without signing here, so it changed nothing.");
  const home = resolveAmcHome(), broken = readSkillTrust() === "corrupt" ? SKILL_TRUST_REL : readSkillSwitches() === "corrupt" ? SKILL_SWITCHES_REL : null;
  if (broken !== null) throw refuse("ADDON_RECORDS_UNREADABLE", `AMC cannot read ${join(home, broken)}. Move that file aside, then try again.`);
}

const KINDS: Readonly<Record<ClaudePluginManifest["notActivated"][number]["kind"], readonly [string, string]>> = {
  hooks: ["hook", "hooks"], mcpServers: ["tool program", "tool programs"], agents: ["helper", "helpers"], commands: ["command in another folder", "commands in other folders"]
};
/** What a plugin brings that AMC leaves alone, in one sentence. */
export function leavesAlone({ notActivated }: Pick<ClaudePluginManifest, "notActivated">): string {
  if (notActivated.length === 0) return "";
  const parts = notActivated.map(({ kind, count }) => `${count} ${KINDS[kind][count === 1 ? 0 : 1]}`), last = parts.pop()!;
  return `AMC does not start the ${parts.length === 0 ? "" : `${parts.join(", ")} and `}${last} in it.`;
}

const pluginsHere = (): readonly AddedPlugin[] => { const store = readSkillTrust(); return store === "corrupt" ? [] : store.plugins; };

export async function readPlugins(workspace: string): Promise<PluginCard[]> {
  const plugins = pluginsHere(), switches = readSkillSwitches();
  const skills = plugins.length === 0 ? [] : (await listSkillsForPage(workspace)).skills;
  return plugins.map((plugin): PluginCard => {
    const now = pluginNow(plugin), own = skills.filter(one => one.name.startsWith(`${plugin.name}:`));
    const state = now.state === "unreadable" ? "gone" : now.state === "changed" ? "changed" : isPluginOff(switches, plugin.name) ? "off" : "on";
    const count = (...states: string[]): number => state === "on" ? own.filter(one => states.includes(one.state)).length : 0;
    return { name: plugin.name, state, address: plugin.source?.url ?? null, version: plugin.source?.commit ?? null, ref: plugin.source?.ref ?? "", folder: plugin.root, addedAt: plugin.addedAt,
      mark: plugin.manifestSha256, work: count("ready"), wait: count("waiting", "changed"), refused: count("refused"), leaves: now.state === "same" ? leavesAlone(now.manifest) : "" };
  });
}

/** `mark`: the version that the person looks at; the terminal has none. */
function pluginMeant(name: string, mark: string | undefined): AddedPlugin {
  const plugin = pluginsHere().find(one => one.name === name);
  if (plugin === undefined) throw new StepRefusal(404, "ADDON_UNKNOWN", `There is no added plugin with this name. ${NOTHING}`);
  if (mark !== undefined && mark !== plugin.manifestSha256) throw refuse("ADDON_CHANGED", "This plugin is another version now. Look at it again.");
  return plugin;
}
const about = ({ name, manifestSha256, source }: Pick<AddedPlugin, "name" | "manifestSha256" | "source">): Record<string, unknown> =>
  ({ kind: "claude-plugin", addon: name, address: source?.url ?? null, commit: source?.commit ?? null, manifestSha256 });

/** The row that stands before every fetch. */
export const fetchRow = (source: GitPluginSource, what: "claude-plugin" | "skill"): AddonStep["row"] =>
  ({ auditType: "ADDON_FETCH", payload: { kind: what, address: source.url, commit: source.commit || null, ...(source.ref !== undefined && { ref: source.ref }) } });

export function planPluginSwitch(workspace: string, name: string, off: boolean, by: string, mark?: string): AddonStep {
  refuseAddonDecisions(workspace);
  const plugin = pluginMeant(name, mark);
  if (isPluginOff(readSkillSwitches(), name) === off) throw refuse("ADDON_NOT_NOW", `This plugin is ${off ? "off" : "on"} already.`);
  return { row: { auditType: "ADDON_DECIDED", payload: { decision: off ? "off" : "on", ...about(plugin) } }, run: () => { switchPlugin(name, off, by); } };
}

/** AMC sets the copy that it fetched aside. A folder of this computer stays where it is. */
export function planPluginRemoval(workspace: string, name: string, by: string, mark?: string): AddonStep {
  refuseAddonDecisions(workspace);
  const plugin = pluginMeant(name, mark);
  return { row: { auditType: "ADDON_DECIDED", payload: { decision: "removed", ...about(plugin) } }, run: () => {
    forgetPlugin(name, workspace);
    setPluginAside(plugin.root);
    if (isPluginOff(readSkillSwitches(), name)) switchPlugin(name, false, by);
  } };
}

const SKILLS_SHOWN = 100;
export interface FoundPlugin {
  readonly name: string;
  readonly address: string;
  readonly host: string;
  readonly version: string;
  readonly ref: string;
  /** When this version was made, or "". */
  readonly date: string;
  readonly files: number;
  readonly bytes: number;
  /** Of all its files. The second fetch has to bring the same. */
  readonly mark: string;
  readonly skills: readonly { readonly name: string; readonly about: string }[];
  readonly skillCount: number;
  readonly leaves: string;
  /** The plugin of this name that is here already and goes away for this one. */
  readonly instead: { readonly address: string | null; readonly version: string | null; readonly folder: string } | null;
  /** What is not the same as in that one. Null without one, or when AMC cannot compare them. */
  readonly changed: readonly ChangedFile[] | null;
}

/** What a fetched copy holds. It reads names and descriptions and starts nothing. */
export function whatIsIn(fetched: FetchedPlugin, source: GitPluginSource & { readonly host: string }): FoundPlugin {
  const manifest = readClaudePluginManifest(fetched.tree), before = pluginsHere().find(one => one.name === manifest.name);
  if (before?.source?.commit === fetched.commit && before.source.url === source.url && pluginNow(before).state === "same") throw refuse("ADDON_NOT_NOW", source.commit === "" ? `You have the newest version of ${manifest.name} already.` : `You have exactly this version of ${manifest.name} already.`);
  const layers = pluginSkillLayers([{ name: manifest.name, root: fetched.tree, manifestSha256: manifest.manifestSha256, addedAt: "" }]);
  const skills = layers.flatMap(({ root, commands }) => buildSkillCatalog([root], undefined, { commands: commands ?? false }).skills);
  return { name: manifest.name, address: source.url, host: source.host, version: fetched.commit, ref: source.ref ?? "", date: fetched.date, files: fetched.files, bytes: fetched.bytes, mark: fetched.mark, leaves: leavesAlone(manifest),
    skillCount: skills.length, skills: skills.slice(0, SKILLS_SHOWN).map(one => ({ name: one.name, about: cleanLabel(one.description).slice(0, 300) })),
    instead: before === undefined ? null : { address: before.source?.url ?? null, version: before.source?.commit ?? null, folder: before.root },
    changed: before?.source === undefined ? null : changedSince(before.root, fetched.tree) };
}

/** Keeps a fetched copy, when it is the one that the person looked at. The copy that it takes the place of is set aside. */
export function planPluginKeeping(fetched: FetchedPlugin, { url, ref }: GitPluginSource, mark: string, workspace: string): AddonStep {
  if (fetched.mark !== mark) throw refuse("ADDON_CHANGED", "The address gave other files than before. Look at it again.");
  const { name, manifestSha256 } = readClaudePluginManifest(fetched.tree), before = pluginsHere().find(one => one.name === name);
  const plugin = { name, manifestSha256, source: { url, commit: fetched.commit, ...(ref !== undefined && { ref }) } };
  return { row: { auditType: "ADDON_DECIDED", payload: { decision: before === undefined ? "added" : "another version", ...about(plugin), filesSha256: mark, ...(before && { before: before.source?.commit ?? null }) } }, run: () => {
    const root = fetched.place(name, true);
    try { recordAddedPlugin({ ...plugin, root }, workspace); } catch (error) { setPluginAside(root); throw error; }
    if (before !== undefined && before.root !== root) setPluginAside(before.root);
  } };
}
