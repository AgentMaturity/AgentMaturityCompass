/** Which files the signed list closes by their name, whether a command keeps to the same names, and which commands only look. closedNames.ts changes the names. */
import { FENCE_CLOSES_GIT, FENCE_HIDES_NAMES } from "../sandbox/fenceFields.js";
import { PROTECTED_DENY_GLOBS, SECRET_PATHS } from "../toolhub/closedPaths.js";
import type { ToolDefinition, ToolsConfig } from "../toolhub/toolsSchema.js";

/** A tool that opens or changes single files, so that a closed name can hold for it. The text search carries the names of its line along, but does not keep them yet. */
export const closesFiles = (tool: ToolDefinition): boolean => ["fs.read", "fs.write", "fs.edit", "apply_patch"].includes(tool.name) || (tool.name === "grep" && tool.deny?.paths !== undefined);
export const fileTools = (list: ToolsConfig): readonly ToolDefinition[] => list.tools.allowedTools.filter(closesFiles);

/** Every pattern that closes files for one of the file tools, without the places that AMC closes in any case. A name that only the line of the search has closes nothing. */
export const closedIn = (list: ToolsConfig): string[] => [...new Set(fileTools(list).filter(({ name }) => name !== "grep").flatMap((tool) => tool.deny?.paths ?? []))].filter((glob) => !PROTECTED_DENY_GLOBS.includes(glob));

/** Whether a command can open none of the files that are closed for the file tools. */
export function commandsKeepNames(list: ToolsConfig): boolean {
  const fence = list.tools.allowedTools.find(({ name, context }) => name === "bash" && context?.kind !== "mcp")?.nativeSandbox, hidden = fence?.hiddenNames;
  return FENCE_HIDES_NAMES && hidden !== undefined && fence?.remote === undefined && [...SECRET_PATHS, ...closedIn(list)].every((glob) => hidden.includes(glob));
}

/** Commands that only look at this folder, for "Let agents look around without a question". `git diff` prints what stands in files, so it is none of them. */
export const LOOKING: readonly string[] = ["ls", "ls -la", "pwd", ...(FENCE_CLOSES_GIT ? ["git status", "git status --short", "git log --oneline -20", "git branch"] : [])];
