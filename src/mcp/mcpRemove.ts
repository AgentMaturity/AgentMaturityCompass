/**
 * Removes a saved tool program with everything that belongs to it here: its settings and their signatures, its tools in
 * this folder's signed list, its place among the ones that are on, and its sign-in when nothing else uses that. Its saved
 * keys stay and are named, because something else may use them. Other folders keep their own list; without the settings
 * nothing starts there either. One of the person's own that was off in all folders leaves that list too, once its file is gone.
 */
import { existsSync } from "node:fs";
import { join } from "node:path";
import YAML from "yaml";
import { loadVerifiedToolsConfigSnapshot, prepareToolsConfigPair } from "../toolhub/toolhubValidators.js";
import type { ToolsConfig } from "../toolhub/toolsSchema.js";
import { listScopedMcpConfigs, McpScopeError, removeScopedMcpConfig, scopedMcpDirs, scopedMcpId, type McpScope, type ScopedMcpConfig } from "./mcpScopes.js";
import { planMcpSignOut } from "./mcpSignOut.js";
import { forgetRemovedMcp, mcpInUse, McpUseError, switchMcp } from "./mcpUse.js";
import { recordNativeMcpPinAudit } from "./nativeMcpAudit.js";

export interface McpRemoval {
  readonly path: string;
  /** How many of its tools left the signed list of this folder. */
  readonly tools: number;
  /** Names of saved keys that it used. They are still there. */
  readonly keys: readonly string[];
  readonly signedOut: boolean;
  /** False when the vault was locked. Only then, when no signed list had to change. */
  readonly recorded: boolean;
}

/** The names of the saved keys that a server gets. */
export function mcpKeysOf({ config: { server } }: Pick<ScopedMcpConfig, "config">): string[] {
  return [...new Set(Object.values((server.transport === "streamable-http" ? server.headerRefs : server.envRefs) ?? {}))];
}

/** The signed list without the tools of this server, or null when it holds none. One of the same name in the other place keeps its own. */
function shorterList(config: ToolsConfig | null, id: string, other: ScopedMcpConfig | undefined): { readonly bytes: Buffer; readonly gone: number } | null {
  const all = config?.tools.allowedTools ?? [];
  const kept = all.filter(({ context }) => context?.kind !== "mcp" || context.server.id !== id || (other !== undefined && context.server.configSha256 === other.sha256));
  return config === null || kept.length === all.length ? null
    : { gone: all.length - kept.length, bytes: Buffer.from(YAML.stringify({ tools: { ...config.tools, allowedTools: kept } })) };
}

/** Everything that can be refused (an unknown name, a locked vault) is refused before the first change. */
export async function removeMcp(workspace: string, scope: McpScope, name: string, credentialsHome?: string): Promise<McpRemoval> {
  const id = scopedMcpId(name), dirs = scopedMcpDirs(workspace, credentialsHome), path = join(dirs[scope], `${id}.json`);
  if (!existsSync(path)) throw new McpScopeError(`${path} does not exist.`, "mcp-scope-missing");
  const { entries } = listScopedMcpConfigs(workspace, dirs), here = (one: McpScope) => entries.find(entry => entry.id === id && entry.scope === one);
  const entry = here(scope), snapshot = loadVerifiedToolsConfigSnapshot(workspace, undefined, { contained: true });
  if (snapshot.config === null && snapshot.signatureExists) throw new McpScopeError("The signature of this folder's list of tools does not fit, so AMC does not change that list. Nothing was removed. Check it: amc tools verify", "mcp-scope-tools-unsigned");
  const shorter = shorterList(snapshot.config, id, here(scope === "user" ? "project" : "user"));
  const list = shorter && await prepareToolsConfigPair(workspace, shorter.bytes);
  const signIn = entry && await planMcpSignOut(workspace, entry, credentialsHome), signedOut = signIn != null && signIn.others.length === 0;
  const use = mcpInUse(workspace, credentialsHome);
  if (use !== "damaged" && `${scope}:${id}` in use) switchMcp(workspace, `${scope}:${id}`, "off", credentialsHome);
  let recorded = true;
  try { recordNativeMcpPinAudit(workspace, { serverId: id, status: "taken-away", ...(entry ? { configDigest: entry.sha256 } : {}) }); }
  catch (error) { if (list) throw error; recorded = false; }
  list?.publish();
  if (signedOut) await signIn.end();
  const removed = removeScopedMcpConfig(dirs, scope, id);
  // Last, when the file is gone. A list that is busy or that AMC cannot change keeps the name: that keeps more off, never less.
  try { if (scope === "user") forgetRemovedMcp(workspace, `user:${id}`, credentialsHome); }
  catch (error) { if (!(error instanceof McpUseError)) throw error; }
  return { path: removed, tools: shorter?.gone ?? 0, keys: entry ? mcpKeysOf(entry) : [], signedOut, recorded };
}
