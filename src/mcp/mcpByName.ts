/**
 * What a person does with one saved tool program by its name: switch it on, switch it off, sign in. The terminal
 * commands (mcpDailyCli.ts) and the chat in the terminal (`/mcp`) both take these steps and print the sentence.
 */
import { McpReviewStopped, signInForMcpTools, type McpSignInPerson } from "./mcpReviewSteps.js";
import { findScopedMcp, McpScopeError, scopedMcpDirs, type ScopedMcpConfig } from "./mcpScopes.js";
import { mcpInUse, switchMcp, switchMcpEverywhere } from "./mcpUse.js";
import { whyMcpFailed } from "./mcpCheck.js";

export const MCP_NOT_RECORDED = "AMC could not write that into its record (is the vault unlocked? amc vault unlock).";

/** Its address, when it is a service that people sign in to. */
export function mcpServiceOf({ id, config: { server } }: ScopedMcpConfig): { readonly url: string; readonly origin: string } {
  if (server.transport !== "streamable-http") throw new McpScopeError(`${id} is a program on this computer. It has no sign-in in AMC.`);
  if (server.headerRefs !== undefined) throw new McpScopeError(`${id} gets a saved key and has no sign-in. To save another key: amc credentials set ${Object.values(server.headerRefs)[0]}`);
  return server;
}

/** Only one with a yes in this folder. Without `must`, one that a chat needs is needed no more. */
export function switchMcpOnByName(workspace: string, name: string, must: boolean, home?: string): ScopedMcpConfig {
  const entry = findScopedMcp(workspace, name, scopedMcpDirs(workspace, home)), { id, scope, here } = entry;
  if (here !== "allowed") throw new McpScopeError(`${id} ${here === "changed" ? "changed since your yes" : "is not allowed in this folder yet"}. Look at its tools first: amc mcp review ${id}`);
  switchMcp(workspace, `${scope}:${id}`, must ? "must" : "on", home);
  return entry;
}

/** Only one of the person's own. One of a project stands in that folder only. */
export function switchMcpEverywhereByName(workspace: string, name: string, off: boolean, home?: string): { readonly id: string; readonly recorded: boolean } {
  const { id, scope } = findScopedMcp(workspace, name, scopedMcpDirs(workspace, home)), to = off ? "off" : "on";
  if (scope !== "user") throw new McpScopeError(`${id} belongs to this folder only. Switch it ${to} here: amc mcp ${to} ${id}`);
  return { id, ...switchMcpEverywhere(workspace, `user:${id}`, off, home) };
}

/** Also one whose file is gone. `name` is the full one, `saved` whether its file is still there. */
export function switchMcpOffByName(workspace: string, name: string, home?: string): { readonly id: string; readonly name: string; readonly saved: boolean; readonly recorded: boolean } {
  const dirs = scopedMcpDirs(workspace, home), use = mcpInUse(workspace, home);
  // A list that AMC cannot read is refused by the switch itself.
  const listed = use === "damaged" ? [] : Object.keys(use).filter(entry => entry === name || entry.endsWith(`:${name}`));
  if (listed.length > 1) throw new McpScopeError(`${name} is on twice. Say which one: amc mcp off project:${name} or amc mcp off user:${name}`);
  const entry = listed[0] ?? (({ scope, id }) => `${scope}:${id}`)(findScopedMcp(workspace, name, dirs));
  const { recorded } = switchMcp(workspace, entry, "off", home);
  let saved = true;
  try { findScopedMcp(workspace, entry, dirs); } catch { saved = false; }
  return { id: entry.slice(entry.indexOf(":") + 1), name: entry, saved, recorded };
}

/** Opens the sign-in of its service, for the person who sits there, and gives back how it ended. */
export async function signInMcpByName(workspace: string, name: string, person: (id: string) => McpSignInPerson, home?: string): Promise<string> {
  const dirs = scopedMcpDirs(workspace, home), entry = findScopedMcp(workspace, name, dirs), { id, here, config } = entry;
  const service = mcpServiceOf(entry), somebody = person(id);
  // The yes to its tools comes with the sign-in part of the settings, so the look does both.
  if (here !== "allowed" || !("auth" in config.server)) throw new McpScopeError(`${id} ${here === "changed" ? "changed since your yes" : here === "not-yet" ? "is not allowed in this folder yet" : "was added without a sign-in"}. Look at its tools, and sign in on the way: amc mcp review ${id}`);
  try {
    const { catalog } = await signInForMcpTools({ workspace, dirs, scope: entry.scope, config, ...(home === undefined ? {} : { credentialsHome: home }) }, somebody);
    return `You are signed in to ${id} (${new URL(service.url).host}).${catalog.digest === config.expectedCatalogDigest ? " Its tools are the ones you allowed." : ` Its tools changed since your yes: amc mcp review ${id}`}`;
  } catch (error) {
    if (!(error instanceof McpReviewStopped)) throw error;
    throw new McpScopeError(error.step === "record" ? "AMC could not write its record, so it asked for no sign-in (is the vault unlocked? amc vault unlock)." : `You are not signed in. ${whyMcpFailed(error.cause)}`);
  }
}
