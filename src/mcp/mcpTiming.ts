/**
 * How long a tool program may take, and whether an AI has its tools from the start (docs/NATIVE_MCP.md). Both stand in the
 * signed settings of the program, so another value needs a new signature. The tools keep the yes that they have: nothing is
 * started or read here, and each start checks them against their fingerprints as before.
 */
import { loadNativeMcpConfiguration, nextProjectMcpReviewGeneration, type NativeMcpConfiguration } from "../setup/nativeMcpConfig.js";
import type { ToolsConfig } from "../toolhub/toolsSchema.js";
import { saveMcpYes, standingMcpYes } from "./mcpReviewSteps.js";
import type { McpScopeDirs, ScopedMcpConfig } from "./mcpScopes.js";
import { NATIVE_MCP_DEFAULT_MAX_TOTAL_MS } from "./nativeMcpClient.js";

export interface McpTiming {
  /** How long the program may stay silent in one call, and how long one call may take when the program reports progress. */
  readonly callMs: number; readonly allMs: number;
  /** "by-itself": the tools are there from the start when a chat has few of them (mountChosenServers.ts). */
  readonly loading: "always" | "when-needed" | "by-itself";
}

export function mcpTimingOf({ server }: NativeMcpConfiguration): McpTiming {
  const callMs = server.timeoutMs ?? 30_000;
  return { callMs, allMs: server.maxTotalMs ?? Math.max(callMs, NATIVE_MCP_DEFAULT_MAX_TOTAL_MS), loading: server.loading ?? "by-itself" };
}

/** Signs the settings with these values and binds the tools of this folder to them. Throws `McpReviewStopped` while nothing is saved yet. */
export async function saveMcpTiming(target: { readonly workspace: string; readonly dirs: McpScopeDirs }, entry: ScopedMcpConfig, policy: ToolsConfig, { callMs, allMs, loading }: McpTiming): Promise<void> {
  const standing = loadNativeMcpConfiguration(entry.path, entry.sha256, { noFollow: true }), { config } = standing, { loading: _before, ...server } = config.server;
  const next: NativeMcpConfiguration = { ...config, server: { ...server, timeoutMs: callMs, maxTotalMs: allMs, ...(loading === "by-itself" ? {} : { loading }) },
    ...(entry.scope === "project" ? { reviewGeneration: nextProjectMcpReviewGeneration(target.workspace, entry.id) } : {}) };
  const { selection, actionClass } = standingMcpYes(standing);
  await saveMcpYes({ ...target, scope: entry.scope, config: next }, policy, { config: next, selection, actionClass }, null);
}
