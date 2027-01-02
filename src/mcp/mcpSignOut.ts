/** Ends the sign-in for a saved tool service on this computer. For the terminal and the page, with the same reach. */
import { nativeMcpSignIns } from "../setup/nativeMcpConfig.js";
import { mcpRightsWords } from "./mcpReviewSteps.js";
import { listScopedMcpConfigs, scopedMcpDirs, type ScopedMcpConfig } from "./mcpScopes.js";
import { recordNativeMcpPinAudit } from "./nativeMcpAudit.js";
import { nativeMcpHttpEndpoint } from "./nativeMcpHttpTransport.js";
import { covers } from "./oauth/discovery.js";

export interface McpSignOut {
  /** Other saved servers that use the same sign-in, so it would end there too. */
  readonly others: readonly string[];
  readonly end: () => Promise<{ readonly recorded: boolean }>;
}

/** What a sign-out would end, or null when this person is not signed in to it. A program on this computer has no sign-in. */
export async function planMcpSignOut(workspace: string, entry: Pick<ScopedMcpConfig, "id" | "path" | "config">, credentialsHome?: string): Promise<McpSignOut | null> {
  const { server } = entry.config, home = credentialsHome === undefined ? {} : { credentialsHome };
  if (server.transport !== "streamable-http" || server.headerRefs !== undefined) return null;
  const endpoint = nativeMcpHttpEndpoint(server.url, server.origin), signIns = nativeMcpSignIns({ workspace, ...home }), resources = await signIns.resourcesFor(endpoint);
  if (resources.length === 0) return null;
  const others = listScopedMcpConfigs(workspace, scopedMcpDirs(workspace, credentialsHome)).entries.filter(other => other.path !== entry.path && other.config.server.transport === "streamable-http"
    && other.config.server.auth !== undefined && resources.some(resource => covers(new URL((other.config.server as { url: string }).url), resource))).map(({ id }) => id);
  return { others, end: async () => {
    const gone = await signIns.remove(endpoint);
    try {
      recordNativeMcpPinAudit(workspace, { serverId: entry.id, status: "signed-out", reason: mcpRightsWords(server.url, [...new Set(gone.flatMap(({ scopes }) => scopes))]) });
      return { recorded: true };
    } catch { return { recorded: false }; }
  } };
}
