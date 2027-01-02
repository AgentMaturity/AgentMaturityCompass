/**
 * The tool programs that a chat in the terminal brings by itself: the ones that are switched on in its folder
 * (mcpUse.ts), or, when a chat goes on, exactly the ones it began with, because its signed record is bound to them.
 *
 * Each server passes the same review as one that is named with `--mcp`. One that does not pass stays out and is named, and
 * only one that the person marked as needed ends the start.
 */
import { z } from "zod";
import { folderToolsToBring } from "../importers/bringFinder.js";
import { reviewNativeMcpConfigurations, type ReviewedNativeMcpServer } from "../setup/nativeMcpConfig.js";
import type { ActionClass } from "../types.js";
import { MCP_NEEDED_WORDS, mcpWordsInChat, type McpNeeds } from "./mcpNeeds.js";
import { findScopedMcp, listScopedMcpConfigs, McpKeptOff, McpScopeError, resolveScopedMcpSelection, scopedMcpDirs, type ScopedMcpConfig } from "./mcpScopes.js";
import { MCP_USE_UNREADABLE, mcpInUse, mcpKeptOff, mcpUseName } from "./mcpUse.js";
import { recordNativeMcpPinAudit } from "./nativeMcpAudit.js";

/** What the saved settings of a chat keep about its servers. */
export const chatServersSchema = z.array(z.strictObject({ name: mcpUseName, sha256: z.string().regex(/^[a-f0-9]{64}$/) })).max(64);
export type ChatServers = Readonly<z.infer<typeof chatServersSchema>>;

export interface McpForChat {
  /** What the chat keeps, to go on with the same ones. */
  readonly kept: ChatServers;
  readonly args: readonly string[];
  readonly needs: McpNeeds | null;
  readonly reviewed: readonly ReviewedNativeMcpServer[];
  /** Lines for the person, each a full sentence. */
  readonly says: readonly string[];
  /** The chat began with other servers, so it goes on in a copy. */
  readonly copy: boolean;
  /** Why the chat does not start at all. */
  readonly stop: string | null;
}
const NO_MCP_FOR_CHAT: McpForChat = { kept: [], args: [], needs: null, reviewed: [], says: [], copy: false, stop: null };

/** The tool programs that a person could use here after one more step. */
export interface WaitingMcp {
  /** The saved ones that wait for a look in this folder. One that is off in all folders waits for nobody. */
  readonly look: readonly ScopedMcpConfig[];
  /** How many AMC could still take over from the file .mcp.json of this folder. Null: the file is there, and AMC has not read it. */
  readonly folder: number | null;
}
/** One look for the terminal and the page. It starts nothing, and opens .mcp.json only in a folder that this computer trusts. */
export function mcpWaiting(workspace: string, saved: readonly ScopedMcpConfig[], credentialsHome?: string): WaitingMcp {
  return { look: saved.filter(({ here, scope, id }) => here === "not-yet" && mcpKeptOff(`${scope}:${id}`, credentialsHome)?.code !== "mcp-off-everywhere"),
    folder: folderToolsToBring(workspace, scopedMcpDirs(workspace, credentialsHome)) };
}

/** What the file .mcp.json of this folder still holds, in one sentence for the terminal. */
const inFolder = (folder: number | null): readonly string[] => folder === 0 ? [] : [folder === null ? "This folder has a file .mcp.json for tool programs. To see what AMC can take over: amc mcp bring"
  : folder === 1 ? "The file .mcp.json of this folder names a tool program that AMC does not have yet. To see it and take it over: amc mcp bring"
    : `The file .mcp.json of this folder names ${folder} tool programs that AMC does not have yet. To see them and take them over: amc mcp bring`];
export const folderMcpNote = (workspace: string, credentialsHome?: string): readonly string[] => inFolder(folderToolsToBring(workspace, scopedMcpDirs(workspace, credentialsHome)));

/** The same in sentences for the start of a chat in the terminal. */
export function waitingMcp(workspace: string, credentialsHome?: string): readonly string[] {
  const { look: [first, ...more], folder } = mcpWaiting(workspace, listScopedMcpConfigs(workspace, scopedMcpDirs(workspace, credentialsHome)).entries, credentialsHome);
  return [
    ...(first === undefined ? [] : [more.length === 0 ? `The tool program ${first.id} waits for your look before an AI can use it: amc mcp review ${first.scope}:${first.id}`
      : `${more.length + 1} tool programs wait for your look before an AI can use them: amc mcp list`]),
    ...inFolder(folder)
  ];
}

/** Why this chat cannot take tool programs, or null. */
export function chatWithoutMcp(chat: { readonly tools: string; readonly toolsTyped: boolean; readonly fixedTools: boolean; readonly onlyPlans: boolean; readonly asks: boolean }): string | null {
  if (chat.tools !== "workspace") return chat.toolsTyped ? "Tool programs stay out of a chat without the tools of this folder." : "Tool programs need a folder that is set up: amc init --coding";
  if (chat.fixedTools) return "This preset has its own list of tools, so tool programs stay out.";
  if (chat.onlyPlans) return "Tool programs stay out while the AI only plans.";
  return chat.asks ? null : "Tool programs stay out of a chat that asks nobody. Start it with --approval-mode default";
}

export function mcpForChat(input: {
  readonly workspace: string; readonly credentialsHome?: string | undefined;
  /** Why this chat takes none, "" when the person said so themselves (--no-mcp), null when it may take them. */
  readonly without: string | null;
  /** The servers that this chat began with; undefined for a new chat, null when nobody knows. */
  readonly began: ChatServers | null | undefined;
  /** The servers that the person named for this chat. They count first. */
  readonly typed: { readonly paths: readonly string[]; readonly pins: readonly string[] | undefined };
  readonly approvalClass: ActionClass;
}): McpForChat {
  const { workspace, began, typed, credentialsHome } = input;
  if (began === null || (began === undefined && input.without === "")) return NO_MCP_FOR_CHAT;
  const use = mcpInUse(workspace, credentialsHome), today = use === "damaged" ? {} : use;
  if (began === undefined && use === "damaged") return { ...NO_MCP_FOR_CHAT, says: [MCP_USE_UNREADABLE] };
  const names = began?.map(({ name }) => name) ?? Object.keys(today).sort();
  if (names.length === 0) return NO_MCP_FOR_CHAT;
  if (input.without !== null) return { ...NO_MCP_FOR_CHAT, copy: began !== undefined, says: [...(input.without === "" ? [] : [input.without]),
    ...(began === undefined ? [] : ["This chat began with tool programs, so it goes on in a copy without them. The first one stays as it is."])] };
  const dirs = scopedMcpDirs(workspace, credentialsHome), says: string[] = [], kept: { name: string; sha256: string }[] = [], needs: Record<string, "may-fail" | "must"> = {};
  let reviewed = typed.paths.length === 0 ? [] : reviewNativeMcpConfigurations(typed.paths, typed.pins, workspace, input.approvalClass);
  const known = new Set(reviewed.map(({ config }) => config.config.server.id)), byHand = reviewed.length;
  for (const name of names) {
    const id = name.slice(name.indexOf(":") + 1), needed = today[name] === "must";
    if (known.has(id)) {
      const twin = kept.find(other => other.name.endsWith(`:${id}`));
      if (twin) says.push(`${id} is on twice, for this folder and only for you. This chat takes ${twin.name}. Switch the other one off: amc mcp off ${name}`);
      continue;
    }
    try {
      const { paths: [path], pins: [pin] } = resolveScopedMcpSelection(workspace, [name], dirs);
      // All of them together, because two servers can also stand in each other's way.
      reviewed = reviewNativeMcpConfigurations([...reviewed.map(({ config }) => config.path), path!], [...reviewed.map(({ config }) => config.sha256), pin!], workspace, input.approvalClass);
      known.add(id);
      kept.push({ name, sha256: pin! }); needs[id] = needed ? "must" : "may-fail";
    } catch (error) {
      const why = whyRefused(workspace, name, id, dirs, error);
      if (needed) return { ...NO_MCP_FOR_CHAT, stop: `${why.replace(/\.$/, "")}. AMC did not start the chat, because ${MCP_NEEDED_WORDS} Go on without it: amc mcp off ${name}` };
      says.push(why);
      // The program that answers never hears of this one, so the row is written here. Without a row nothing starts either.
      try { recordNativeMcpPinAudit(workspace, { serverId: id, status: "left-out", reason: "refused before the start" }); } catch { /* the vault is locked, and the chat says that itself */ }
    }
  }
  const copy = began !== undefined && JSON.stringify(began) !== JSON.stringify(kept);
  if (copy) says.push("This chat began with other tool programs, so it goes on in a copy. The first one stays as it is.");
  return { kept, says, copy, needs: kept.length === 0 ? null : needs, reviewed: reviewed.slice(byHand), stop: null,
    args: reviewed.slice(byHand).flatMap(({ config }) => ["--mcp-config", config.path, "--mcp-config-sha256", config.sha256]) };
}

function whyRefused(workspace: string, name: string, id: string, dirs: ReturnType<typeof scopedMcpDirs>, error: unknown): string {
  if (error instanceof McpKeptOff) return `${id} stays out of this chat: ${mcpWordsInChat(error.message)}`;
  try { if (findScopedMcp(workspace, name, dirs).here === "changed") return `${id} changed since your yes. It is off until you look again: amc mcp review ${name}`; }
  catch { /* the first error says it */ }
  if (error instanceof McpScopeError && error.code === "mcp-scope-missing") return `${id} is not saved any more, so it stays out of this chat. Take it off the list: amc mcp off ${name}`;
  return `${id} stays out of this chat: ${error instanceof Error ? error.message.replace(/^--mcp \S+: /, "") : "AMC could not read it."}`;
}
