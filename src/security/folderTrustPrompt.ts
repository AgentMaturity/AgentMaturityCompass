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
import { loadInstructionFiles } from "../prompt/context/instructionFiles.js";
import { ruleFiles } from "../prompt/context/ruleFiles.js";
import { governedSkillCatalog } from "../skills/skillTiers.js";
import { workspaceSkillRoots } from "../skills/skillTurn.js";
import { loadNativeCommandHooks } from "../extensions/nativeCommandHookConfig.js";
import { scopedMcpDirs } from "../mcp/mcpScopes.js";
import { interactiveOperator } from "../vault/operatorContext.js";
import { cleanLabel } from "../utils/untrustedFence.js";
import { noteFolderInitialisedWithoutConsent, recordFolderConsent } from "./workspaceTrust.js";

const SHOWN = 20;

/** Display only: what would load from this folder once trusted, and whether every source could be listed. */
export function folderGatedContent(workspace: string): { readonly lines: readonly string[]; readonly complete: boolean } {
  const found: string[] = [];
  let complete = true;
  const list = (read: () => void): void => { try { read(); } catch { complete = false; } };
  list(() => { for (const file of loadInstructionFiles({ workspace, workspaceOnly: true }).included) found.push(`instruction file ${file.candidate.displayPath}`); });
  list(() => { for (const rule of ruleFiles(workspace).files) if (rule.paths !== null) found.push(`instruction file ${rule.name}, once the agent opens a file like ${rule.paths.join(", ")}`); });
  list(() => { for (const skill of governedSkillCatalog(workspaceSkillRoots(workspace, "", { ignoreFolderTrust: true })).skills.filter(one => one.governance.scope === "amc" || one.governance.scope === "claude-project")) found.push(`${skill.kind} ${skill.name}`); });
  list(() => { if (loadNativeCommandHooks(workspace).status !== "absent") found.push("hooks file .amc/hooks.json"); });
  // HL-24: trust also lets the folder's .env supply provider keys. Listed before the MCP servers, which can be many.
  list(() => { if (existsSync(join(workspace, ".env"))) found.push("credentials file .env"); });
  list(() => {
    try { for (const name of readdirSync(scopedMcpDirs(workspace).project)) if (name.endsWith(".json")) found.push(`MCP server .amc/mcp/${name}`); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
  });
  return { lines: found.map(cleanLabel), complete };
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
  listing: (workspace: string) => ReturnType<typeof folderGatedContent> = folderGatedContent): Promise<boolean> {
  if (!interactiveOperator({ workspace }).ok) return false;
  if (startedEmpty) return recordFolderConsent(workspace, "command");
  let trusted = false;
  if (io.noQuestion !== true) {
    const content = listing(workspace);
    io.log("This folder already had files before this command. Once you trust it, AMC gives the agent its own files, including:");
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
