/** The tool programs of one run in the terminal: start them, tell the person, and write down which ones the answer had. */
import type { AgentToolset } from "../agent/agentToolset.js";
import { resolveNativeMcpServer, type ReviewedNativeMcpServer } from "../setup/nativeMcpConfig.js";
import { reportNativeInteractiveMcpMount } from "../setup/nativeInteractiveMcp.js";
import { mcpNeedsFrom, mcpWordsInChat, mcpWordsOfRun } from "./mcpNeeds.js";
import { McpKeptOff } from "./mcpScopes.js";
import { McpServerNeeded, mountChosenServers, type ChosenMcpServers } from "./mountChosenServers.js";
import { mountNativeMcpServerForSession } from "./nativeMcpClient.js";
import { recordNativeMcpPinAudit } from "./nativeMcpAudit.js";
import { recordMountedMcpReview } from "./nativeMcpReviewPin.js";
import type { nativeMcpSamplingRun } from "../cli/nativeMcpSamplingRun.js";

export interface RunServers extends ChosenMcpServers {
  /** One signed row for each server in the record of the answer: what ran, and what was left out. Never the program's own words. */
  readonly record: (write: (receipt: Record<string, unknown>) => unknown) => void;
}

/** Null when a server that the person marked as needed did not start, or when the person keeps one of them off; `error` said why. */
export async function mountRunServers(input: {
  readonly servers: readonly ReviewedNativeMcpServer[]; readonly toolset: AgentToolset; readonly agentId: string; readonly chat: string; readonly signal: AbortSignal;
  readonly options: { readonly credentialsHome?: string; readonly credentialsFile?: string; /** The chat that goes on. */ readonly session?: string };
  readonly sampling: ReturnType<typeof nativeMcpSamplingRun> | undefined;
  readonly progress: (line: string) => void; readonly error: (line: string) => void;
}): Promise<RunServers | null> {
  const workspace = process.cwd(), needs = mcpNeedsFrom(), inChat = needs !== null;
  try {
    const chosen = await mountChosenServers({ servers: input.servers, needs, signal: input.signal, chat: input.chat, amcHome: input.options.credentialsHome, start: async ({ config, review }, signal, direct) => {
      const server = await resolveNativeMcpServer(config.config, { ...input.options, workspace });
      return mountNativeMcpServerForSession({ server, workspace, agentId: input.agentId, toolset: input.toolset, ...review, direct, signal }, input.sampling?.forServer(config, workspace));
    } });
    for (const { mount } of chosen.mounted) reportNativeInteractiveMcpMount(mount, input.progress, inChat, input.options.session !== undefined);
    for (const { says } of chosen.leftOut) input.error(inChat ? mcpWordsInChat(says) : says);
    return { ...chosen, record: write => {
      for (const { config, mount } of chosen.mounted) recordMountedMcpReview(workspace, config, mount.receipt.catalogDigest, write);
      for (const { config, why } of chosen.leftOut) recordNativeMcpPinAudit(workspace, { serverId: config.config.server.id, configDigest: config.sha256, status: "left-out", reason: why }, write);
    } };
  } catch (error) {
    if (!(error instanceof McpServerNeeded || error instanceof McpKeptOff)) throw error;
    input.error(error instanceof McpKeptOff ? mcpWordsOfRun(error.message) : error.message);
    return null;
  }
}
