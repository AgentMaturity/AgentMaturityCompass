/** Which files the signed list closes by their name, whether a command keeps to the same names, and which commands only look. closedNames.ts changes the names. */
import { FENCE_CLOSES_GIT, FENCE_HIDES_NAMES } from "../sandbox/fenceFields.js";
import { PROTECTED_DENY_GLOBS, SECRET_PATHS } from "../toolhub/closedPaths.js";
import type { ToolDefinition, ToolsConfig } from "../toolhub/toolsSchema.js";

/** A tool that opens or changes single files, so that a closed name can hold for it. The text search carries the names of its line along, but does not keep them yet. */
export const closesFiles = (tool: ToolDefinition): boolean => ["fs.read", "fs.write", "fs.edit", "apply_patch"].includes(tool.name) || (tool.name === "grep" && tool.deny?.paths !== undefined);
export const fileTools = (list: ToolsConfig): readonly ToolDefinition[] => list.tools.allowedTools.filter(closesFiles);

/** "**\/customers.csv" is how the signed list writes customers.csv, and "**\/keys/**" the folder keys/. Any other pattern stays as it is. */
export const closedName = (glob: string): string => {
  const [, name, folder] = /^\*\*\/((?:[^*]|\*(?!\*))+?)(\/\*\*)?$/.exec(glob) ?? [];
  return name === undefined ? glob : `${name}${folder === undefined ? "" : "/"}`;
};
/** Whether AMC wrote this entry from a name. Any other pattern came by hand. */
export const isName = (glob: string): boolean => closedName(glob) !== glob && !PROTECTED_DENY_GLOBS.includes(glob);

const closedBy = (tools: readonly ToolDefinition[]): string[] => [...new Set(tools.flatMap((tool) => tool.deny?.paths ?? []))].filter((glob) => !PROTECTED_DENY_GLOBS.includes(glob));
/** Every pattern that closes files for one of the file tools, without the places that AMC closes in any case. A name that only the line of the search has closes nothing. */
export const closedIn = (list: ToolsConfig): string[] => closedBy(fileTools(list).filter(({ name }) => name !== "grep"));
/** The same with the line of the search: what a file tool that comes back, and the fence of commands, close too. */
export const closedByOwner = (list: ToolsConfig): string[] => closedBy(fileTools(list));

/** What the file tools close and a command can still open. Null: the fence closes no names here. */
export function openForCommands(list: ToolsConfig): readonly string[] | null {
  const fence = list.tools.allowedTools.find(({ name, context }) => name === "bash" && context?.kind !== "mcp")?.nativeSandbox, hidden = fence?.hiddenNames;
  return !FENCE_HIDES_NAMES || hidden === undefined || fence?.remote !== undefined ? null : [...SECRET_PATHS, ...closedByOwner(list)].filter((glob) => !hidden.includes(glob));
}
/** Whether a command can open none of the files that are closed for the file tools. */
export const commandsKeepNames = (list: ToolsConfig): boolean => openForCommands(list)?.length === 0;

/** Commands that only look at this folder, for "Let agents look around without a question". `git diff` prints what stands in files, so it is none of them. */
export const LOOKING: readonly string[] = ["ls", "ls -la", "pwd", ...(FENCE_CLOSES_GIT ? ["git status", "git status --short", "git log --oneline -20", "git branch"] : [])];
