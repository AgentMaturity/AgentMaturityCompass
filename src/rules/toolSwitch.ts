/** Switching a tool on or off. A tool that is off has no line in the signed list. When it comes back it gets its last line, with every limit. */
import { NATIVE_BUILTIN_CAPABILITIES, NATIVE_DELEGATION_CAPABILITIES, type NativeToolCapability } from "../agent/nativeToolCapabilities.js";
import { managedFloorDenial } from "../managed/managedFloor.js";
import { loadManagedState } from "../managed/managedPolicy.js";
import { fileToolRows } from "../setup/startingRules.js";
import { defaultToolsConfig, type ToolDefinition, type ToolsConfig } from "../toolhub/toolsSchema.js";
import { ListRefusal, type ListEdit } from "./listChange.js";
import { listBytes, listRows, parseList } from "./listRows.js";
import { withNamesOfToday } from "./closedNames.js";
import { byName, toolName } from "./ruleWords.js";

export const COMPANY_CLOSED = "Your organisation does not allow this tool on this computer.";
export const IN_CONNECTIONS = "Change this in Connections";
const BY_HAND = "Write it into .amc/tools.yaml, then run amc tools sign.";

/** AMC's own tools. The one that only answers an outside agent, and the one of a planning turn, are no choice of a person. */
export const OWN_TOOLS: ReadonlyMap<string, NativeToolCapability> = new Map([...NATIVE_BUILTIN_CAPABILITIES, ...NATIVE_DELEGATION_CAPABILITIES]
  .filter(({ name }) => name !== "acp_delegate_permission" && name !== "plan_exit").map((tool) => [tool.name, tool]));

/** The earlier lists, the newest first, read once and only when somebody asks. */
export type Earlier = () => readonly ToolsConfig[];
export function earlierLists(workspace: string): Earlier {
  let lists: ToolsConfig[] | undefined;
  return () => {
    if (lists !== undefined) return lists;
    lists = [];
    try {
      // A copy that is gone or changed is left out. An older one may still have the line.
      for (const { previous } of listRows(workspace)) { try { lists.push(parseList(listBytes(workspace, previous))); } catch { continue; } }
    } catch { /* The rows do not verify, so AMC knows of no earlier list. */ }
    return lists;
  };
}

export const closedByCompany = (tool: ToolDefinition): boolean =>
  managedFloorDenial(loadManagedState(), { name: tool.name, definition: tool, declaredClass: tool.actionClass, requestedMode: "EXECUTE" }) !== undefined;

interface Line { readonly tool: ToolDefinition; readonly version: ToolsConfig["tools"]["version"] }
/** The line a tool gets when it comes on, or why it does not come on here. */
export function lineFor(name: string, now: ToolsConfig, earlier: Earlier): Line | string {
  const own = OWN_TOOLS.get(name);
  if (own === undefined) return "AMC does not have this tool.";
  const { version } = now.tools, before = earlier().find((list) => byName(list).has(name));
  const last: Line | null = before === undefined ? null : { tool: byName(before).get(name)!, version: before.tools.version };
  if (name === "bash") return "Use the button Let agents run commands. It shows what a command can reach first.";
  // A request to the internet or an outside agent needs more than a switch: a fence, a list of sites, a program.
  if (own.actionClass !== "READ_ONLY" && own.actionClass !== "WRITE_LOW" && last === null) return `${toolName(name)} needs more than a switch. ${BY_HAND}`;
  const fileTools = ["fs.read", "fs.write", "fs.edit", "apply_patch"];
  // A file tool that never stood here gets the folders and the closed files of the one that does, never more.
  const sibling = fileTools.includes(name) ? fileTools.map((one) => byName(now).get(one)).find((one) => one?.actionClass === own.actionClass) ?? fileToolRows().find((one) => one.actionClass === own.actionClass) : undefined;
  const line = last ?? { version, tool: sibling === undefined ? defaultToolsConfig().tools.allowedTools.find((one) => one.name === name) ?? { name, actionClass: own.actionClass }
    : { name, actionClass: own.actionClass, allow: sibling.allow, deny: sibling.deny, requireExecTicket: sibling.requireExecTicket } };
  return closedByCompany(line.tool) ? COMPANY_CLOSED : { tool: withNamesOfToday(line.tool, now), version: line.version > version ? line.version : version };
}

/** The change for `changeList`. Tools that are there already, or gone already, stay as they are. */
export const switchTools = (workspace: string, names: readonly string[], on: boolean): ListEdit => (document, now) => {
  const list = ["tools", "allowedTools"], had = byName(now);
  if (!on) {
    const connected = names.find((name) => had.get(name)?.context?.kind === "mcp");
    if (connected !== undefined) throw new ListRefusal("NOT_POSSIBLE", `${connected} belongs to a tool program. ${IN_CONNECTIONS}.`);
    const goes = (name: string): boolean => names.includes(name);
    for (let index = now.tools.allowedTools.length - 1; index >= 0; index -= 1) if (goes(now.tools.allowedTools[index]!.name)) document.deleteIn([...list, index]);
    return { tools: { ...now.tools, allowedTools: now.tools.allowedTools.filter(({ name }) => !goes(name)) } };
  }
  const earlier = earlierLists(workspace);
  let { version } = now.tools;
  const added = names.filter((name) => !had.has(name)).map((name) => {
    const line = lineFor(name, now, earlier);
    if (typeof line === "string") throw new ListRefusal("NOT_POSSIBLE", line);
    if (line.version > version) version = line.version;
    document.addIn(list, document.createNode(JSON.parse(JSON.stringify(line.tool))));
    return line.tool;
  });
  if (version !== now.tools.version) document.setIn(["tools", "version"], version);
  return { tools: { ...now.tools, version, allowedTools: [...now.tools.allowedTools, ...added] } };
};
