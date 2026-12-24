/**
 * Starts the reviewed servers of one run or one chat, side by side. A script and an editor name their servers, and there
 * each one has to start. A chat brings the servers that a person switched on: when one of those fails, the chat goes on
 * without it and says why, except for a server that the person marked as needed.
 *
 * What a program said last goes to the person alone. The record gets a fixed word, and the AI gets nothing.
 */
import type { LoadedNativeMcpConfiguration, ReviewedNativeMcpServer } from "../setup/nativeMcpConfig.js";
import { mcpFileChanged, whyMcpFailed } from "./mcpCheck.js";
import { MCP_NEEDED_WORDS, type McpNeeds } from "./mcpNeeds.js";
import { noteNotStarted, notStartedIn } from "./mcpNotStarted.js";
import { wantsSignIn } from "./mcpReviewSteps.js";
import { nativeMcpFailureDiagnostics, type MountedNativeMcpServer } from "./nativeMcpClient.js";
import { McpCatalogPinRefused, mcpChangeWords } from "./nativeMcpReviewPin.js";

/** A server that the person marked as needed did not start. The message is for the person. */
export class McpServerNeeded extends Error {
  constructor(message: string, readonly id: string, cause: unknown) { super(message, { cause }); this.name = "McpServerNeeded"; }
}

export interface LeftOutMcpServer { readonly config: LoadedNativeMcpConfiguration; readonly why: "changed" | "wants a sign-in" | "did not start"; readonly says: string }
export interface ChosenMcpServers {
  readonly mounted: readonly { readonly config: LoadedNativeMcpConfiguration; readonly mount: MountedNativeMcpServer }[];
  readonly leftOut: readonly LeftOutMcpServer[];
}

function leftOut({ config }: ReviewedNativeMcpServer, error: unknown, needed: boolean): LeftOutMcpServer {
  const { id } = config.config.server, need = needed ? `, and ${MCP_NEEDED_WORDS}` : ".", without = needed ? `. Go on without it: amc mcp off ${id}` : "";
  if (error instanceof McpCatalogPinRefused || mcpFileChanged(error)) {
    const what = `${id} changed${error instanceof McpCatalogPinRefused ? " its tools" : ""} since your yes`, words = error instanceof McpCatalogPinRefused ? mcpChangeWords(error.difference) : "its program file is another one";
    return { config, why: "changed", says: needed ? `${what} (${words})${need} Look again: amc mcp review ${id}. Go on without it: amc mcp off ${id}`
      : `${what}: ${words}. It is off until you look again: amc mcp review ${id}` };
  }
  if (wantsSignIn(error, config.config)) return { config, why: "wants a sign-in", says: `${id} wants a sign-in${need} Sign in: amc mcp login ${id}${without}` };
  const why = whyMcpFailed(error), words = nativeMcpFailureDiagnostics(error) === undefined ? why[0]!.toUpperCase() + why.slice(1) : `Last words of the program: ${why}`;
  return { config, why: "did not start", says: `${id} did not start${need} ${words}${/[.!?]$/.test(words) ? "" : "."} Look closer: amc mcp test ${id}${without}` };
}

/** It did not start with an earlier question of this chat, so nobody waits for it again. */
const stillOut = ({ config }: ReviewedNativeMcpServer): LeftOutMcpServer => ({ config, why: "did not start",
  says: `${config.config.server.id} did not start earlier in this chat, so it stays out. When this works, your next question has it: amc mcp test ${config.config.server.id}` });

/** Small AIs do not manage to search for a tool, load it and call it. With this many tools or fewer, a chat has all of them from the start. */
const FEW_TOOLS = 20;

/**
 * `start` resolves and mounts one server until `signal` ends. Throws when a server that has to start does not: its own error
 * where a script or an editor named it, `McpServerNeeded` where a person marked it. Then every other one is closed again.
 * `chat` is the session: one that may fail and did not start in it is not started again there (mcpNotStarted.ts).
 */
export async function mountChosenServers(input: {
  readonly servers: readonly ReviewedNativeMcpServer[]; readonly needs: McpNeeds | null; readonly signal: AbortSignal;
  readonly chat: string; readonly amcHome: string | undefined;
  readonly start: (server: ReviewedNativeMcpServer, signal: AbortSignal, direct: boolean) => Promise<MountedNativeMcpServer>;
}): Promise<ChosenMcpServers> {
  const { servers, signal } = input, need = (server: ReviewedNativeMcpServer) => input.needs?.[server.config.config.server.id];
  // Counted over all of them, also one that does not start, so that a chat that goes on has its tools in the same way.
  const few = input.needs !== null && servers.reduce((sum, { review }) => sum + review.grants.length, 0) <= FEW_TOOLS;
  const direct = ({ config: { config: { server: { loading } } } }: ReviewedNativeMcpServer) => loading === undefined ? few : loading === "always";
  const stop = new AbortController(), lifetime = AbortSignal.any([signal, stop.signal]);
  const out = input.needs === null ? new Set<string>() : notStartedIn(input.chat, input.amcHome);
  const mayFail = (server: ReviewedNativeMcpServer) => need(server) === "may-fail", waits = (server: ReviewedNativeMcpServer) => mayFail(server) && out.has(server.config.sha256);
  let ended: { readonly server: ReviewedNativeMcpServer; readonly error: unknown } | undefined;
  const results = await Promise.all(servers.map(async server => {
    if (waits(server)) return { server, still: true };
    try { return { server, mount: await input.start(server, lifetime, direct(server)) }; }
    catch (error) {
      // The first one ends the start. The others are cancelled by it, and their errors would say only that.
      if (!mayFail(server) && ended === undefined) { ended = { server, error }; stop.abort(); }
      return { server, error };
    }
  }));
  const mounted = results.flatMap(result => "mount" in result ? [{ config: result.server.config, mount: result.mount! }] : []);
  if (ended !== undefined || signal.aborted) {
    stop.abort();
    await Promise.allSettled(mounted.map(({ mount }) => mount.close()));
    if (ended === undefined) throw new Error("The start of the tool programs was cancelled.");
    throw need(ended.server) === "must" && !signal.aborted ? new McpServerNeeded(leftOut(ended.server, ended.error, true).says, ended.server.config.config.server.id, ended.error) : ended.error;
  }
  const left = results.flatMap(result => "mount" in result ? [] : "still" in result ? [stillOut(result.server)] : [leftOut(result.server, result.error, false)]);
  noteNotStarted(input.chat, left.flatMap(({ why, config: { sha256 } }) => why === "did not start" && !out.has(sha256) ? [sha256] : []), input.amcHome);
  return { mounted, leftOut: left };
}
