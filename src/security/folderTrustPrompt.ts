/**
 * HP-19: the one way a person's setup command (`amc init` in every form, the coding setup, `amc setup`) trusts the
 * folder it ran in. Running a setup command in a cloned repository is not consent to load that repository's own
 * instruction files, skills, hooks and MCP servers, so:
 *
 * - not a person at a terminal (`interactiveOperator`): nothing is recorded;
 * - a folder with none of those files: recorded;
 * - a folder with some: what would load is listed (kinds and names, cleaned, at most 20) and one question is asked,
 *   default no. Only a typed `yes` records. A flag never answers it (`noQuestion` from `--auto` and the like).
 *
 * When nothing is recorded the folder stays noted as initialised without consent, and one line names `amc trust workspace`.
 * The enumeration reuses the loaders' own discovery: instruction files, the skill catalog, the hooks file and the project
 * MCP directory.
 */
import { readdirSync } from "node:fs";
import { loadInstructionFiles } from "../prompt/context/instructionFiles.js";
import { buildSkillCatalog } from "../skills/skillCatalog.js";
import { workspaceSkillRoots } from "../skills/skillTurn.js";
import { loadNativeCommandHooks } from "../extensions/nativeCommandHookConfig.js";
import { scopedMcpDirs } from "../mcp/mcpScopes.js";
import { interactiveOperator } from "../vault/operatorContext.js";
import { cleanLabel } from "../utils/untrustedFence.js";
import { noteFolderInitialisedWithoutConsent, recordFolderConsent } from "./workspaceTrust.js";

const SHOWN = 20;

/** What would load from this folder once trusted, as "kind name" lines; empty when nothing would. */
export function folderGatedContent(workspace: string): string[] {
  const found: string[] = [];
  const quietly = (read: () => void): void => { try { read(); } catch { /* an unreadable source loads nothing either */ } };
  quietly(() => { for (const file of loadInstructionFiles({ workspace, workspaceOnly: true }).included) found.push(`instruction file ${file.candidate.displayPath}`); });
  quietly(() => { for (const skill of buildSkillCatalog(workspaceSkillRoots(workspace, undefined, { ignoreFolderTrust: true })).skills) found.push(`${skill.kind} ${skill.name}`); });
  quietly(() => { if (loadNativeCommandHooks(workspace).status !== "absent") found.push("hooks file .amc/hooks.json"); });
  quietly(() => { for (const name of readdirSync(scopedMcpDirs(workspace).project)) if (name.endsWith(".json")) found.push(`MCP server .amc/mcp/${name}`); });
  return found.map(cleanLabel);
}

export interface FolderTrustQuestion {
  /** The line typed after the prompt, or null at the end of input (codingAdoption's terminal reader). */
  readonly line: (prompt: string) => Promise<string | null>;
  readonly log: (line: string) => void;
  /** Set by a flag such as `--auto`: the question is not asked, and a folder with its own files is not trusted. */
  readonly noQuestion?: boolean;
}

/** Record trust for a person's setup command in this folder, asking first when the folder has its own files. */
export async function recordPersonFolderTrust(workspace: string, io: FolderTrustQuestion): Promise<boolean> {
  if (!interactiveOperator({ workspace }).ok) return false;
  const content = folderGatedContent(workspace);
  if (content.length === 0) return recordFolderConsent(workspace, "command");
  let trusted = false;
  if (io.noQuestion !== true) {
    io.log("This folder has its own files AMC would give the agent once you trust it:");
    for (const line of content.slice(0, SHOWN)) io.log(`  ${line}`);
    if (content.length > SHOWN) io.log(`  and ${content.length - SHOWN} more`);
    const answer = await io.line("Trust this folder's files on this machine? Type yes to trust them, anything else to leave them out: ");
    trusted = answer?.trim().toLowerCase() === "yes" && recordFolderConsent(workspace, "command");
  }
  if (!trusted) {
    noteFolderInitialisedWithoutConsent(workspace);
    io.log("This folder's own instruction files, skills, hooks and MCP servers are not trusted. To trust them later, run: amc trust workspace");
  }
  return trusted;
}
