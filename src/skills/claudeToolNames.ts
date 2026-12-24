import { NATIVE_BUILTIN_CAPABILITIES, NATIVE_DELEGATION_CAPABILITIES } from "../agent/nativeToolCapabilities.js";
import { cleanLabel } from "../utils/untrustedFence.js";

/**
 * The tools of Claude Code by the names of AMC, for the `disallowed-tools` of a skill that was written for Claude Code. One
 * tool there can be several here, and all of them close: a patch writes files as well. An empty list is a tool that AMC does
 * not have, so there is nothing to close.
 */
export const CLAUDE_TOOLS: Readonly<Record<string, readonly string[]>> = Object.freeze({
  Read: ["fs.read"], Write: ["fs.write", "apply_patch"], Edit: ["fs.edit", "apply_patch"], MultiEdit: ["fs.edit", "apply_patch"],
  Bash: ["bash"], BashOutput: ["job_output"], KillShell: ["job_kill"], Grep: ["grep"], Glob: ["glob"], LS: ["ls"],
  WebFetch: ["web_fetch"], WebSearch: ["web_search"], Task: ["delegate"], Agent: ["delegate"], Skill: ["skill.load"], SlashCommand: ["skill.load"],
  TodoWrite: ["todo"], AskUserQuestion: ["ask_user"], ExitPlanMode: ["plan_exit"], EnterPlanMode: [], NotebookEdit: [], NotebookRead: []
});

/** The names of AMC for these names. A name that is not in the table stays as it is written. */
export const inAmcNames = (names: readonly string[]): readonly string[] =>
  Object.freeze([...new Set(names.flatMap(name => Object.hasOwn(CLAUDE_TOOLS, name) ? CLAUDE_TOOLS[name]! : [name]))]);

const KNOWN: ReadonlySet<string> = new Set([...NATIVE_BUILTIN_CAPABILITIES, ...NATIVE_DELEGATION_CAPABILITIES].map(one => one.name));
/** What a person is told about names that AMC does not know, or null when it knows them all. */
export function strangeToolWords(names: readonly string[]): string | null {
  const strange = strangeTools(names).map(cleanLabel);
  return strange.length === 0 ? null : `It closes ${strange.join(", ")}. AMC does not know ${strange.length === 1 ? "this name" : "these names"}, so a chat with tools uses it only when such a tool is there.`;
}

/** The names that no tool of AMC has: a typing mistake, or a tool that comes from somewhere else. */
export const strangeTools = (names: readonly string[]): readonly string[] => names.filter(name => !KNOWN.has(name));
