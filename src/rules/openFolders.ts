/** Folders outside the workspace that one agent may read. An owner opens and closes them, and nothing changes there. */
import { realpathSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { agentExists, normalizeAgentId } from "../fleet/paths.js";
import { readAgentRules } from "../governor/agentRules.js";
import { FOLDER_TOOL } from "../toolhub/folderFields.js";
import { closedFolder } from "../toolhub/openFolders.js";
import type { ToolDefinition, ToolsConfig } from "../toolhub/toolsSchema.js";
import { ListRefusal, type ListEdit } from "./listChange.js";
import { byName } from "./ruleWords.js";
import { closedByCompany, COMPANY_CLOSED } from "./toolSwitch.js";

export interface FolderEdit { readonly path: string; readonly agent: string; readonly on: boolean }
export interface FoldersView { readonly open: readonly { readonly path: string; readonly agent: string; /** Why nothing is read there now, or null. */ readonly problem: string | null }[] }
const no = (message: string): ListRefusal => new ListRefusal("NOT_POSSIBLE", message);

/** The real place of what a person typed, so that a link that somebody turns later opens nothing else. */
function placeOf(typed: string): string {
  const text = typed.trim(), whole = text === "~" || text.startsWith("~/") ? join(homedir(), text.slice(1)) : text;
  if (!isAbsolute(whole)) throw no("Write the whole path of the folder, for example ~/projects/api.");
  try { return realpathSync.native(resolve(whole)); } catch { throw no("AMC finds no folder there."); }
}

/** An agent that an owner keeps in one folder could never use another one, so AMC says that now and not at the first call. */
function agentFor(workspace: string, name: string): string {
  const agent = name.trim() === "" ? "" : normalizeAgentId(name);
  if (agent === "" || !agentExists(workspace, agent)) throw no("There is no agent with this name here.");
  const own = readAgentRules(workspace, agent);
  if (own.state === "refused") throw no(own.reason);
  if (own.state === "signed" && own.rules.folder !== null) throw no(`The rules of the agent ${agent} keep it in the folder ${own.rules.folder}. Change these rules first.`);
  return agent;
}

export const editFolders = (workspace: string, { path: typed, agent: name, on }: FolderEdit): ListEdit => (document, now) => {
  const index = now.tools.allowedTools.findIndex((tool) => tool.name === FOLDER_TOOL), here = now.tools.allowedTools[index], open = here?.folders ?? [], list = ["tools", "allowedTools"];
  const path = on ? placeOf(typed) : open.some((one) => one.path === typed) ? typed : placeOf(typed), agent = on ? agentFor(workspace, name) : name, same = (one: { path: string; agent: string }): boolean => one.path === path && one.agent === agent;
  if (on === open.some(same)) throw new ListRefusal("NOTHING_TO_CHANGE", on ? "This agent may read this folder already." : "This folder is not open for this agent.");
  const problem = on ? closedFolder(workspace, path) : null;
  if (problem !== null) throw no(problem);
  if (on && open.length >= 16) throw no("The list holds 16 folders at most. Close one first.");
  const folders = on ? [...open, { path, agent }] : open.filter((one) => !same(one));
  const others = now.tools.allowedTools.filter((tool) => tool !== here);
  // Without a folder this tool can do nothing, so its line goes with the last one.
  if (folders.length === 0) { document.deleteIn([...list, index]); return { tools: { ...now.tools, allowedTools: others } }; }
  const line: ToolDefinition = { ...here, name: FOLDER_TOOL, actionClass: "READ_ONLY", folders };
  if (on && closedByCompany(line)) throw no(COMPANY_CLOSED);
  if (here === undefined) document.addIn(list, document.createNode(JSON.parse(JSON.stringify(line))));
  else document.setIn([...list, index, "folders"], document.createNode(JSON.parse(JSON.stringify(folders))));
  if (now.tools.version !== 4) document.setIn(["tools", "version"], 4);
  return { tools: { ...now.tools, version: 4, allowedTools: here === undefined ? [...others, line] : now.tools.allowedTools.map((tool) => tool === here ? line : tool) } };
};

export const foldersView = (workspace: string, list: ToolsConfig): FoldersView =>
  ({ open: (byName(list).get(FOLDER_TOOL)?.folders ?? []).map(({ path, agent }) => ({ path, agent, problem: closedFolder(workspace, path) })) });
