/** Which files the signed list closes by their name, whether a command keeps to the same names, and which commands only look. closedNames.ts changes the names. */
import { PROTECTED_DENY_GLOBS, SECRET_PATHS } from "../toolhub/closedPaths.js";
import type { ToolDefinition, ToolsConfig } from "../toolhub/toolsSchema.js";

/** A tool that opens or changes single files, so that a closed name can hold for it. The text search keeps to the names of its own line and to those of fs.read. */
export const closesFiles = (tool: ToolDefinition): boolean => ["fs.read", "fs.write", "fs.edit", "apply_patch"].includes(tool.name) || (tool.name === "grep" && tool.deny?.paths !== undefined);
export const fileTools = (list: ToolsConfig): readonly ToolDefinition[] => list.tools.allowedTools.filter(closesFiles);

/** "**\/customers.csv" is how the signed list writes customers.csv, and "**\/keys/**" the folder keys/. Any other pattern stays as it is. */
export const closedName = (glob: string): string => {
  const [, name, folder] = /^\*\*\/((?:[^*]|\*(?!\*))+?)(\/\*\*)?$/.exec(glob) ?? [];
  return name === undefined ? glob : `${name}${folder === undefined ? "" : "/"}`;
};
/** Whether AMC wrote this entry from a name. Any other pattern came by hand. */
export const isName = (glob: string): boolean => closedName(glob) !== glob && !PROTECTED_DENY_GLOBS.includes(glob);

/** Every pattern that closes files for one of the file tools, without the places that AMC closes in any case. */
export const closedIn = (list: ToolsConfig): string[] => [...new Set(fileTools(list).flatMap((tool) => tool.deny?.paths ?? []))].filter((glob) => !PROTECTED_DENY_GLOBS.includes(glob));

/** What the file tools close and a command can still open. Null: the fence closes no names here. */
export function openForCommands(list: ToolsConfig): readonly string[] | null {
  const fence = list.tools.allowedTools.find(({ name, context }) => name === "bash" && context?.kind !== "mcp")?.nativeSandbox, hidden = fence?.hiddenNames;
  return hidden === undefined || fence?.remote !== undefined ? null : [...SECRET_PATHS, ...closedIn(list)].filter((glob) => !hidden.includes(glob));
}
/** Whether a command can open none of the files that are closed for the file tools. */
export const commandsKeepNames = (list: ToolsConfig): boolean => openForCommands(list)?.length === 0;

/** What stands for all commands that only look (onlyLooks.ts) wherever AMC names a rule: on the page, in a terminal and in the record. */
export const LOOKS = "commands that only look";
/** Whole lines that only look too. `git diff` prints what stands in files, also in closed ones, so it is none of them. */
export const LOOKING: readonly string[] = ["ls", "ls -la", "pwd", "git status", "git status --short", "git log --oneline -20", "git branch"];
/** Whether a command that ran by this rule only looked. A line of several commands names the rule of each one, with commas. */
export const onlyLookedBy = (rule: unknown): boolean => typeof rule === "string" && rule.split(", ").every((one) => one === LOOKS || LOOKING.includes(one));
/** Git starts programs that the settings of a Git folder name, also of one inside this folder. A line that ran without a question gets these settings, which win over each file, so that it only looks. A filter can have any name, so Git also leaves out the settings in the home folder that all commands share. */
const QUIET = [["core.fsmonitor", "false"], ["core.hooksPath", "/dev/null"], ["diff.ignoreSubmodules", "all"], ["log.showSignature", "false"], ["format.pretty", "medium"]] as const;
const QUIET_GIT: Readonly<Record<string, string>> = { GIT_CONFIG_GLOBAL: "/dev/null", GIT_NO_LAZY_FETCH: "1", GIT_ALLOW_PROTOCOL: "none", GIT_CONFIG_COUNT: String(QUIET.length), ...Object.fromEntries(QUIET.flatMap(([key, value], at) => [[`GIT_CONFIG_KEY_${at}`, key], [`GIT_CONFIG_VALUE_${at}`, value]])) };
export const gitForLooking = (rule: string | undefined): Readonly<Record<string, string>> => onlyLookedBy(rule) ? QUIET_GIT : {};
