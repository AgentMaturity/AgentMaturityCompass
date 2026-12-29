/**
 * HP-19: the one way a person's setup command (`amc init` in every form, the coding setup, `amc setup`) trusts the
 * folder it ran in. Running a setup command in a cloned repository is not consent to load that repository's own
 * instruction files, skills, hooks and MCP servers, so:
 *
 * - not a person at a terminal (`interactiveOperator`): nothing is recorded;
 * - a folder that did not exist or was empty (no entry at all, dotfiles included) when the command started: recorded;
 * - any other folder: one question, default no. Only a typed `yes` records. A flag never answers it (`noQuestion` from
 *   `--auto`, `--minimal` and the like), and no question possible means no record.
 *
 * The list shown before the question is for the person only and decides nothing: it reuses the loaders' discovery
 * (root instruction files, the skill catalog without AMC's home, the hooks file, the project MCP directory), says when a step could not be
 * read, and says that instruction files in subfolders load too when the agent works there. When nothing is recorded the
 * folder stays noted as initialised without consent, and one line names `amc trust workspace`.
 */
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { checkpointRootInWorkspace } from "../catalog/compiler/activate.js";
import { keysetAnchoring } from "../keys/keyset.js";
import { broughtAis } from "../llm/workspaceAis.js";
import { managedExtensionRefusal } from "../managed/managedFloor.js";
import { loadManagedState } from "../managed/managedPolicy.js";
import { loadInstructionFiles } from "../prompt/context/instructionFiles.js";
import { ruleFiles } from "../prompt/context/ruleFiles.js";
import { governedSkillCatalog } from "../skills/skillTiers.js";
import { workspaceSkillRoots } from "../skills/skillTurn.js";
import { loadNativeCommandHooks } from "../extensions/nativeCommandHookConfig.js";
import { scopedMcpDirs } from "../mcp/mcpScopes.js";
import { interactiveOperator } from "../vault/operatorContext.js";
import { readContainedOrNull } from "../utils/containedFs.js";
import { sha256Hex } from "../utils/hash.js";
import { canonicalize } from "../utils/json.js";
import { cleanLabel } from "../utils/untrustedFence.js";
import { noteFolderInitialisedWithoutConsent, recordFolderConsent, workspaceTrustVerdict } from "./workspaceTrust.js";

const SHOWN = 20, MAX_FILE_BYTES = 1024 * 1024;

/** One thing that a folder brings along. `count` counts the programs inside one hooks file. */
export interface FolderItem { readonly kind: "instructions" | "skill" | "command" | "hooks" | "keys" | "address" | "helper" | "server"; readonly name: string; readonly count?: number }
const LABEL: Readonly<Record<FolderItem["kind"], string>> = { instructions: "instruction file", skill: "skill", command: "command", hooks: "hooks file", keys: "credentials file", address: "address that gets the questions for AIs or the web searches:", helper: "kind of helper", server: "MCP server" };

/** Display only: what would load from this folder once trusted, and whether every source could be listed. `digest` changes with the names and with the text of the instruction, hooks, helper and server files. */
export function folderGatedContent(workspace: string): { readonly lines: readonly string[]; readonly complete: boolean; readonly items: readonly FolderItem[]; readonly digest: string } {
  const found: FolderItem[] = [], texts: string[] = [];
  let complete = true;
  const list = (read: () => void): void => { try { read(); } catch { complete = false; } };
  list(() => { for (const file of loadInstructionFiles({ workspace, workspaceOnly: true }).included.filter(one => !one.candidate.displayPath.startsWith("../"))) { found.push({ kind: "instructions", name: file.candidate.displayPath }); texts.push(file.sha256); } });
  list(() => { for (const { name, paths } of ruleFiles(workspace).files) if (paths !== null) { found.push({ kind: "instructions", name: `${name}, once the agent opens a file like ${paths.join(", ")}` }); texts.push(sha256Hex(readContainedOrNull(workspace, name, MAX_FILE_BYTES) ?? "")); } });
  list(() => { for (const skill of governedSkillCatalog(workspaceSkillRoots(workspace, "", { ignoreFolderTrust: true })).skills.filter(one => (one.governance.scope === "amc" && one.governance.tier !== "builtin") || one.governance.scope === "claude-project" || one.governance.scope === "pi-project")) { found.push({ kind: skill.kind, name: skill.name }); texts.push(skill.digest); } });
  list(() => {
    const load = loadNativeCommandHooks(workspace), hooks = load.status === "absent" ? load.paused : load; // hooks that are switched off are still in the folder
    if (hooks === undefined) return;
    found.push({ kind: "hooks", name: ".amc/hooks.json", ...("handlers" in hooks && { count: hooks.handlers.length + (hooks.off?.length ?? 0) }) });
    texts.push("mark" in hooks ? hooks.mark : hooks.sha256 ?? "");
  });
  // HL-24: trust also lets the folder's .env supply provider keys. Listed before the MCP servers, which can be many.
  list(() => { if (existsSync(join(workspace, ".env"))) found.push({ kind: "keys", name: ".env" }); });
  // Where this computer set the folder up itself, an owner here named these addresses.
  list(() => { const ais = keysetAnchoring(workspace).state === "committed" ? null : broughtAis(workspace); if (ais !== null) { found.push(...ais.hosts.map(name => ({ kind: "address" as const, name }))); texts.push(ais.digest); } });
  const files = (kind: "helper" | "server", at: string, folder: string, end: string): void => list(() => {
    try { for (const name of readdirSync(at).sort()) if (name.endsWith(end)) { found.push({ kind, name: `${folder}/${name}` }); texts.push(sha256Hex(readContainedOrNull(workspace, `${folder}/${name}`, MAX_FILE_BYTES) ?? "")); } }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
  });
  files("helper", join(workspace, ".amc", "agents"), ".amc/agents", ".md");
  files("server", scopedMcpDirs(workspace).project, ".amc/mcp", ".json");
  const items = found.map(item => ({ ...item, name: cleanLabel(item.name) }));
  return { lines: items.map(({ kind, name }) => `${LABEL[kind]} ${name}`), complete, items, digest: sha256Hex(canonicalize({ complete, items, texts })) };
}

const READ_BY_AN_AI: ReadonlySet<FolderItem["kind"]> = new Set(["instructions", "skill", "command", "helper"]);
/** What a yes to the folder does by itself, a sentence for each: what an AI reads, and what AMC takes for itself. Hooks and tool programs wait for a yes of their own. */
export function countsWithTrust(workspace: string, { items, lines }: Pick<ReturnType<typeof folderGatedContent>, "items" | "lines"> = folderGatedContent(workspace)): readonly string[] {
  const read = lines.filter((_, at) => READ_BY_AN_AI.has(items[at]!.kind)), hosts = items.filter(({ kind }) => kind === "address").map(({ name }) => name);
  return [
    ...(read.length === 0 ? [] : [`An AI that works here gets these from the next question on: ${read.slice(0, SHOWN).join(", ")}${read.length > SHOWN ? ` and ${read.length - SHOWN} more` : ""}.`]),
    ...(items.some(({ kind }) => kind === "keys") ? ["AMC may use the keys for AI companies that stand in its file .env."] : []),
    ...(hosts.length === 0 ? [] : [`Questions for AIs, or web searches, go to: ${hosts.join(", ")}.`])];
}
/** The paper before that yes. Which skills wait is decided in src/skills/skillTiers.ts, and what stops a chat in src/extensions/nativeCommandHooks.ts. */
export function trustPaper(workspace: string): readonly string[] {
  const content = folderGatedContent(workspace), counts = countsWithTrust(workspace, content);
  return ["This happens when you trust this folder:", ...(counts.length === 0 ? ["- It has no file for an AI at its top. One that comes later counts too."] : counts.map(line => `- ${line}`)),
    "- Files with instructions in the folders below count too, when the AI works there.",
    managedExtensionRefusal(loadManagedState(), "unreviewedSkills") === null ? "- Its own skills and commands, in .amc and .agents, count at once, also ones that come later." : "- The rules of this organisation let AMC use signed skills only.",
    "- Hooks, tool programs and skills from other programs still wait for a yes of their own. So does a skill that comes or changes while a chat is open.",
    ...(content.items.some(({ kind }) => kind === "hooks") ? ["- This folder has hooks. No chat answers here until you read and accept them."] : [])];
}

/** Why AMC can write nothing into the records of this folder, said before the first question. Null: it can. */
export const noRecordsHere = (workspace: string): string | null => checkpointRootInWorkspace(workspace)
  ? "AMC keeps no records in a folder that holds AMC's own files, such as your home folder. Go to a folder that you work in, and type the same there." : null;
/** Nothing in this folder was ever signed, by nobody, so AMC may make keys here for the first yes. A copy of somebody else's folder is never set up this way. */
export function nothingSignedYet(workspace: string): boolean {
  if (noRecordsHere(workspace) !== null) return false;
  if (!existsSync(join(workspace, ".amc"))) return true;
  const verdict = workspaceTrustVerdict(workspace);
  return verdict.state === "trusted" && verdict.reason === "no-signer";
}

export interface FolderTrustQuestion {
  /** The line typed after the prompt, or null at the end of input (codingAdoption's terminal reader). */
  readonly line: (prompt: string) => Promise<string | null>;
  readonly log: (line: string) => void;
  /** Set by a flag such as `--auto`: the question is not asked, and a folder with its own files is not trusted. */
  readonly noQuestion?: boolean;
}

/** Record trust for a person's setup command in this folder: silently only for a folder that started empty. */
export async function recordPersonFolderTrust(workspace: string, io: FolderTrustQuestion, startedEmpty: boolean,
  listing: (workspace: string) => Pick<ReturnType<typeof folderGatedContent>, "lines" | "complete"> = folderGatedContent): Promise<boolean> {
  if (!interactiveOperator({ workspace }).ok) return false;
  if (startedEmpty) return recordFolderConsent(workspace, "command");
  let trusted = false;
  if (io.noQuestion !== true) {
    const content = listing(workspace);
    io.log(`This folder already had files before this command. ${content.lines.length > 0 || !content.complete ? "Once you trust it, AMC gives the agent its own files, including:"
      : "AMC found no AGENTS.md, skill, hook or other file for an agent at its top."}`);
    for (const line of content.lines.slice(0, SHOWN)) io.log(`  ${line}`);
    if (content.lines.length > SHOWN) io.log(`  and ${content.lines.length - SHOWN} more`);
    if (!content.complete) io.log("  (this folder's files could not be fully listed)");
    io.log("Instruction files in subfolders (AGENTS.md, CLAUDE.md and the like) load too when the agent works there.");
    const answer = await io.line("Trust this folder's files on this machine? Type yes to trust them, anything else to leave them out: ");
    trusted = answer?.trim().toLowerCase() === "yes" && recordFolderConsent(workspace, "command");
  }
  if (!trusted) {
    noteFolderInitialisedWithoutConsent(workspace);
    io.log("This folder's own instruction files, skills, hooks, project MCP servers and .env file are not trusted. To trust them later, run: amc trust workspace");
  }
  return trusted;
}
