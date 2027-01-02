/**
 * The two lists of allowed commands, `commands` (begins with these words) and `exactCommands`, judged as one. Without
 * either of them every command may run. So the first entry makes AMC stricter, and taking the last one away less strict.
 */
import type { ToolDefinition, ToolsConfig } from "../toolhub/toolsSchema.js";

const COMMANDS = ({ tools }: ToolsConfig): ToolDefinition | undefined => tools.allowedTools.find(({ name, context }) => name === "bash" && context?.kind !== "mcp");
const shown = (list: readonly string[] | undefined): string => list === undefined ? "absent" : JSON.stringify(list);

export function commandListWeakenings(before: ToolsConfig, after: ToolsConfig): string[] {
  const [was, is] = [COMMANDS(before)?.allow, COMMANDS(after)?.allow];
  if (COMMANDS(before) === undefined || COMMANDS(after) === undefined || (was?.commands === undefined && was?.exactCommands === undefined)) return [];
  const open = is?.commands === undefined && is?.exactCommands === undefined;
  return (["commands", "exactCommands"] as const).filter((key) => open ? was[key] !== undefined : (is?.[key] ?? []).some((entry) => was[key]?.includes(entry) !== true))
    .map((key) => `tools: allowedTools[bash].allow.${key} ${shown(was[key])} -> ${shown(is?.[key])}`);
}

/** One line without these two lists, for a comparison that judges every list by itself. No list about questions says the same as an empty one. */
export function withoutCommandLists(line: ToolDefinition): ToolDefinition {
  const tool = line.name === "bash" && line.context?.kind !== "mcp" ? { ...line, questions: { ...line.questions, skip: line.questions?.skip ?? [], always: line.questions?.always ?? [] } } : line;
  if (tool.allow?.commands === undefined && tool.allow?.exactCommands === undefined) return tool;
  const { commands: _commands, exactCommands: _exact, ...allow } = tool.allow;
  return { ...tool, allow };
}
