/**
 * The tool programs of a chat on the page. The browser sends names only. AMC looks each one up, and the chat's signed
 * record keeps the name, the fingerprint of its settings and its tools. Each start of the chat takes exactly these, never
 * today's list, and none of them after somebody looked at one again.
 */
import { join } from "node:path";
import { AMCNativeRefusedError } from "../sdk/nativeAgentErrors.js";
import type { AMCNativeClient, AMCNativeClientOptions } from "../sdk/nativeAgentClient.js";
import { reviewNativeMcpConfigurations } from "../setup/nativeMcpConfig.js";
import { NativeTaskServiceError } from "../studio/nativeTaskTypes.js";
import { chatMcpSchema, type ChatMcp } from "./chatMcpRecord.js";
import { MCP_NEEDS_ENV } from "./mcpNeeds.js";
import { findScopedMcp, McpScopeError, resolveScopedMcpSelection, scopedMcpDirs } from "./mcpScopes.js";
import { mcpInUse } from "./mcpUse.js";
import { nativeMcpToolName } from "./nativeMcpClient.js";

/** The record of a chat has room for 32 KB, and its messages and its name need most of it (src/studio/nativeTaskDescriptors.ts). */
const MOST_BYTES = 8 * 1024;
const LOOK = "Look at it under Connections, Tool programs.";
export const ONLY_WATCHED = "Tool programs work in a chat of your own that a person watches.";
const nameOf = (id: string): string => id.slice(id.indexOf(":") + 1);
const refuse = (code: string, words: string): never => { throw new NativeTaskServiceError(code, 409, words); };

/** The entry for the record of a new chat. Throws a sentence for the person when one of them cannot come along. */
export function serversForChat(workspace: string, names: readonly string[], amcHome?: string): ChatMcp {
  const use = mcpInUse(workspace, amcHome), dirs = scopedMcpDirs(workspace, amcHome), paths: string[] = [], pins: string[] = [], ids = new Set<string>();
  for (const name of names) {
    const id = nameOf(name);
    if (ids.has(id)) refuse("MCP_TWICE", `${id} is there twice, for this folder and only for you. Choose one of them.`);
    ids.add(id);
    try {
      const { paths: [path], pins: [pin] } = resolveScopedMcpSelection(workspace, [name], dirs);
      paths.push(path!); pins.push(pin!);
      reviewNativeMcpConfigurations([path!], [pin!], workspace, "WRITE_HIGH");
    } catch (error) { refuse("MCP_NOT_READY", whyNot(workspace, name, dirs, error)); }
  }
  let reviewed: ReturnType<typeof reviewNativeMcpConfigurations> = [];
  try { reviewed = reviewNativeMcpConfigurations(paths, pins, workspace, "WRITE_HIGH"); }
  catch { refuse("MCP_NOT_READY", "Two of these tool programs give a tool the same name. Take one of them out of this chat."); }
  const made = reviewed.map(({ config, review }, at) => ({ id: names[at]!, sha256: config.sha256, must: use !== "damaged" && use[names[at]!] === "must",
    tools: review.grants.map(({ name, actionClass }) => {
      const as = nativeMcpToolName(config.config.server.id, name);
      return { name: /^[\x20-\x7e]{1,128}$/.test(name) ? name : as, as, kind: actionClass };
    }) }));
  const entry = chatMcpSchema.safeParse(made);
  if (!entry.success || Buffer.byteLength(JSON.stringify(entry.data)) > MOST_BYTES)
    return refuse("MCP_TOO_MANY", "These tool programs have more tools than one chat can keep. Take one of them out of this chat.");
  return entry.data;
}

function whyNot(workspace: string, name: string, dirs: ReturnType<typeof scopedMcpDirs>, error: unknown): string {
  const id = nameOf(name);
  if (error instanceof McpScopeError && error.code === "mcp-scope-missing") return `${id} is not saved any more. Take it out of this chat.`;
  if (error instanceof McpScopeError && error.code === "mcp-off-everywhere") return `${id} is off in all your folders. Take it out of this chat, or switch it on again under Connections, Tool programs.`;
  if (error instanceof McpScopeError && error.code === "mcp-use-unreadable") return `AMC cannot read which tool programs are off in all your folders, so ${id} does not start. Take it out of this chat, or see what to do in a terminal: amc mcp list`;
  if (error instanceof McpScopeError && error.code === "mcp-scope-untrusted-folder") return `${id} belongs to this folder, and nobody here has said yet that AMC may trust the folder. Take it out of this chat.`;
  try { if (findScopedMcp(workspace, name, dirs).here === "not-yet") return `${id} is not allowed in this folder yet. ${LOOK}`; }
  catch { /* the sentence below fits */ }
  return `${id} changed since somebody allowed it. ${LOOK}`;
}

/** Refuses a chat that began with settings which somebody changed, allowed again or removed since. */
export function assertChatServers(workspace: string, mcp: ChatMcp, amcHome?: string): void {
  const dirs = scopedMcpDirs(workspace, amcHome);
  for (const { id: name, sha256 } of mcp) {
    const id = nameOf(name);
    let now: string | undefined;
    try { now = resolveScopedMcpSelection(workspace, [name], dirs).pins[0]; }
    catch (error) {
      if (error instanceof McpScopeError && error.code === "mcp-scope-missing") refuse("MCP_CHANGED", `${id} is not saved any more, and this chat began with it. Start a new chat.`);
      if (error instanceof McpScopeError && error.code === "mcp-off-everywhere") refuse("MCP_CHANGED", `${id} is off in all your folders, and this chat began with it. Start a new chat, or switch it on again under Connections, Tool programs.`);
      if (error instanceof McpScopeError && error.code === "mcp-use-unreadable") refuse("MCP_CHANGED", `AMC cannot read which tool programs are off in all your folders, so ${id} does not start, and this chat began with it. Start a new chat, or see what to do in a terminal: amc mcp list`);
      refuse("MCP_CHANGED", `${id} changed after this chat began. ${LOOK} Then start a new chat.`);
    }
    if (now !== sha256) refuse("MCP_CHANGED", `${id} was looked at again after this chat began. Start a new chat to use it.`);
  }
}

/** The part of a chat's program that brings its servers. The program itself checks the fingerprint and the yes once more. */
export function chatServerOptions(workspace: string, mcp: ChatMcp, amcHome?: string): { readonly options: Pick<AMCNativeClientOptions, "mcpConfig" | "mcpConfigSha256">; readonly env: NodeJS.ProcessEnv } {
  const dirs = scopedMcpDirs(workspace, amcHome);
  return {
    options: { mcpConfig: mcp.map(({ id }) => join(dirs[id.startsWith("user:") ? "user" : "project"], `${nameOf(id)}.json`)), mcpConfigSha256: mcp.map(({ sha256 }) => sha256) },
    env: { [MCP_NEEDS_ENV]: JSON.stringify(Object.fromEntries(mcp.map(({ id, must }) => [nameOf(id), must ? "must" : "may-fail"]))) }
  };
}

/** The ones that did not start, so that the chat can say so. Never a reason to stop a chat that works without them. */
export async function serversLeftOut(client: AMCNativeClient, sessionId: string, mcp: ChatMcp): Promise<readonly string[]> {
  try {
    const running = new Set((await client.mcpStatus(sessionId)).servers?.map(({ serverId }) => serverId));
    return mcp.map(({ id }) => id).filter(id => !running.has(nameOf(id)));
  } catch { return []; }
}

/** A program that the person marked as needed did not start. The last words of that program stay away from here. */
export function serverNeeded(mcp: ChatMcp | undefined, error: unknown): NativeTaskServiceError | undefined {
  if (!(error instanceof AMCNativeRefusedError) || (error.data as { reason?: unknown } | null | undefined)?.reason !== "mcp-server-needed") return undefined;
  const needed = mcp?.filter(({ must }) => must) ?? [], one = needed.length === 1 ? nameOf(needed[0]!.id) : "A tool program";
  return new NativeTaskServiceError("MCP_NEEDED", 409, `${one} did not start, and a chat here needs it. ${LOOK}`);
}
