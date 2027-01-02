/** Switching a tool on or off. A tool that is off has no line in the signed list. When it comes back it gets its last line, with every limit. */
import { NATIVE_BUILTIN_CAPABILITIES, NATIVE_DELEGATION_CAPABILITIES, type NativeToolCapability } from "../agent/nativeToolCapabilities.js";
import { managedFloorDenial } from "../managed/managedFloor.js";
import { loadManagedState } from "../managed/managedPolicy.js";
import { BACKGROUND_TOOLS, fileToolRows } from "../setup/startingRules.js";
import { FOLDER_TOOL } from "../toolhub/folderFields.js";
import { defaultToolsConfig, type ToolDefinition, type ToolsConfig } from "../toolhub/toolsSchema.js";
import { ListRefusal, type ListEdit } from "./listChange.js";
import { listBytes, listRows, NEWEST, parseList } from "./listRows.js";
import { withNamesOfToday } from "./closedNames.js";
import { byName, toolName } from "./ruleWords.js";

export const COMPANY_CLOSED = "Your organisation does not allow this tool on this computer.";
export const IN_CONNECTIONS = "Change this in Connections";
const BY_HAND = "Write it into .amc/tools.yaml, then run amc tools sign.";

/** AMC's own tools. The one that only answers an outside agent, and the one of a planning turn, are no choice of a person. */
export const OWN_TOOLS: ReadonlyMap<string, NativeToolCapability> = new Map([...NATIVE_BUILTIN_CAPABILITIES, ...NATIVE_DELEGATION_CAPABILITIES]
  .filter(({ name }) => name !== "acp_delegate_permission" && name !== "plan_exit").map((tool) => [tool.name, tool]));

/** The earlier lists, the newest first, read once and only when somebody asks. Null stands for lists that AMC cannot read, or does not look at any more. */
export type Earlier = () => readonly (ToolsConfig | null)[];
/** The newest earlier list with this tool, and whether a list after it is missing, so that the tool may have had other limits. */
export function lastList(earlier: Earlier, name: string): { readonly list: ToolsConfig | undefined; readonly gap: boolean } {
  const lists = earlier(), at = lists.findIndex((list) => list !== null && byName(list).has(name));
  return { list: lists[at] ?? undefined, gap: lists.slice(0, at < 0 ? undefined : at).includes(null) };
}
/** What the owner reads when tools come on and AMC does not know all of their earlier limits, or null. */
export function limitsUnknown(workspace: string, before: ToolsConfig, after: ToolsConfig): string | null {
  const here = byName(before), earlier = earlierLists(workspace);
  const names = after.tools.allowedTools.filter(({ name, context }) => context?.kind !== "mcp" && !here.has(name) && lastList(earlier, name).gap).map(({ name }) => toolName(name));
  return names.length === 0 ? null : `AMC could not read every earlier list. This may have had other limits before: ${names.join(", ")}.`;
}
export function earlierLists(workspace: string): Earlier {
  let lists: (ToolsConfig | null)[] | undefined;
  return () => {
    if (lists !== undefined) return lists;
    lists = [];
    try {
      const rows = listRows(workspace);
      // An older list may still have the line when a copy is gone or changed.
      for (const { previous } of rows) { try { lists.push(parseList(listBytes(workspace, previous))); } catch { lists.push(null); } }
      if (rows.length >= NEWEST) lists.push(null);
    } catch { lists.push(null); } // the rows do not verify, so AMC knows of no earlier list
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
  const { version } = now.tools, before = lastList(earlier, name).list;
  const last: Line | null = before === undefined ? null : { tool: byName(before).get(name)!, version: before.tools.version };
  if (name === "bash") return "Use the button Let agents run commands. It shows what a command can reach first.";
  if (last === null && (name === "web_fetch" || name === "web_search")) return `${toolName(name)} needs the name of a site first. Add it under Which sites.`;
  if (last === null && name === FOLDER_TOOL) return `${toolName(name)} needs a folder first. Add it under More folders.`;
  const background = BACKGROUND_TOOLS.some((one) => one.name === name);
  if (background && byName(now).get("bash")?.nativeSandbox === undefined) return `${toolName(name)} comes with Run a command.`;
  // A request to the internet or an outside agent needs more than a switch: a fence, a list of sites, a program.
  if (!background && own.actionClass !== "READ_ONLY" && own.actionClass !== "WRITE_LOW" && last === null) return `${toolName(name)} needs more than a switch. ${BY_HAND}`;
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
    // A command in the background runs as bash, so it goes with it.
    const goes = (name: string): boolean => names.includes(name) || (names.includes("bash") && BACKGROUND_TOOLS.some((tool) => tool.name === name));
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
