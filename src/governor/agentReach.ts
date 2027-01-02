/**
 * How far an agent with rules of its own can reach. AMC does not start a program for it that AMC cannot hold to those rules.
 * While an owner has set a folder, the agent uses files inside this folder only: with the tools listed here, each time on
 * the place the path really leads to. Besides them only tools run that open no file. Every other tool does not run, because
 * it could give out files from elsewhere, and neither does a new one until somebody looked at it and put it on a list here.
 */
import { insideWorkspace, insideWorkspaceNoLinks } from "../tools/builtin/workspacePath.js";
import { argumentStrings, checkedArgumentStrings, PATH_ARGUMENTS } from "../toolhub/toolArgumentRoles.js";
import { stopOf, type AgentRulesState } from "./agentRules.js";

/** Each names every file or folder it opens in `path`. */
const FILE_TOOLS: ReadonlySet<string> = new Set(["fs.read", "fs.write", "fs.edit", "apply_patch", "ls", "glob", "grep"]);
/** These open no file, and give out nothing that was in one. */
export const WITHOUT_FILES: ReadonlySet<string> = new Set(["ask_user", "todo", "plan", "plan_exit", "get_goal", "amc_look", "tool_search", "web_fetch", "web_search", "http.fetch"]);
/** These start a program that can do things AMC does not see one by one. A command is a kind of action, so an owner can say never to it. */
const PROGRAMS: ReadonlySet<string> = new Set(["run_code", "acp_delegate"]);

const folderOf = (own: AgentRulesState): string | null => own.state === "signed" ? own.rules.folder : null;
const onlyIn = (folder: string): string => `This agent may only use files in the folder ${folder}.`;
/** A list that an owner emptied again holds no rule. */
const hasRules = (own: AgentRulesState): boolean => own.state === "signed"
  && (own.rules.folder !== null || Object.keys(own.rules.actions).length > 0 || Object.keys(own.rules.dailyLimits).length > 0);

/** Why AMC starts no other program as a helper of this agent, or null. */
export const programRefusal = (own: AgentRulesState): string | null =>
  stopOf(own) ?? (hasRules(own) ? "This agent has rules of its own, and AMC cannot hold another program to them." : null);

/** Why a call through hooks does not run whose program picks the file by itself in a way AMC cannot follow, or null. */
export function unsureFileRefusal(own: AgentRulesState): string | null {
  const folder = folderOf(own);
  return folder === null ? null : `${onlyIn(folder)} AMC cannot tell for sure which file this program opens.`;
}

/** Why this tool never runs for the agent, whatever it is asked to do, or null. */
export function toolRefusal(own: AgentRulesState, workspace: string, toolName: string): string | null {
  if (PROGRAMS.has(toolName) && hasRules(own)) return `This agent has rules of its own, and AMC cannot hold the program that ${toolName} starts to them.`;
  const folder = folderOf(own);
  if (folder === null || WITHOUT_FILES.has(toolName)) return null;
  if (!FILE_TOOLS.has(toolName)) return `${onlyIn(folder)} AMC cannot hold ${toolName} to it.`;
  try {
    insideWorkspaceNoLinks(workspace, folder);
    return null;
  } catch { return `${onlyIn(folder)} Something else is in its place now, so an owner has to look at it.`; }
}

/** What a person reads beside a yes to one of these tools, or "". */
export const folderNote = (own: AgentRulesState, toolNames: readonly string[]): string =>
  folderOf(own) !== null && toolNames.some((name) => FILE_TOOLS.has(name)) ? ` Only files in the folder ${folderOf(own)}.` : "";

/** Why this call does not run, by its tool or by what it names, or null. `args`: the arguments, with the files of a patch in `path`. */
export function reachRefusal(own: AgentRulesState, workspace: string, toolName: string, args: Readonly<Record<string, unknown>>): string | null {
  const never = toolRefusal(own, workspace, toolName), folder = folderOf(own);
  if (never !== null || folder === null || !FILE_TOOLS.has(toolName)) return never;
  const named = checkedArgumentStrings(args, PATH_ARGUMENTS);
  if (!Array.isArray(named) || argumentStrings(args, ["path"]).length === 0) return `${onlyIn(folder)} Name a path in it.`;
  try {
    const place = insideWorkspaceNoLinks(workspace, folder).full;
    for (const path of named) insideWorkspace(workspace, path, place);
    return null;
  } catch { return onlyIn(folder); }
}
