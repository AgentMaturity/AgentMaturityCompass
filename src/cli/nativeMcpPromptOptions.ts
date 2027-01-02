import { lstatSync, realpathSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { InvalidArgumentError, type Command } from "commander";
import type { AgentLoopCliIo } from "../cli-agent-options.js";
import { denyPromptByCommandHooks } from "../extensions/nativeCommandHooks.js";
import type { ComposedToolSession } from "../kernel/agentLoopRunner.js";
import { jsonForTerminal, shownServerText } from "../mcp/mcpAddReview.js";
import { McpKeptOff, McpScopeError, refuseKeptOffRequest, resolveScopedMcpSelection, scopedMcpDirs, scopedProjectSignatureValid } from "../mcp/mcpScopes.js";
import { listNativeMcpPrompts, NativeMcpPromptRefused, parseNativeMcpPromptSelection, useNativeMcpPrompt } from "../mcp/nativeMcpPrompts.js";
import { admitFolderContent } from "../security/workspaceTrust.js";
import { loadNativeMcpConfiguration, NativeMcpConfigError, projectRootForMcpConfig, resolveNativeMcpServer } from "../setup/nativeMcpConfig.js";
import { isWithin } from "../utils/pathSafety.js";
import { interactiveOperator, operatorRefusalText } from "../vault/operatorContext.js";

interface PromptCredentials { readonly credentialsHome?: string; readonly credentialsFile?: string }
interface PromptRunSelection extends PromptCredentials {
  readonly mcpPrompt?: string;
  readonly mcpPromptConfig?: string;
  readonly mcpPromptArg?: readonly string[];
  readonly audioInput?: string;
  readonly goalRounds?: string;
  readonly workflowPlan?: string;
  readonly plan?: boolean;
  readonly approvalMode?: string;
}

export function withMcpPromptRunOptions(command: Command): Command {
  return command.option("--mcp-prompt <mcp:server/name>", "use a selected MCP prompt as untrusted user-side text for this turn")
    .option("--mcp-prompt-config <path>", "use this explicit MCP config for the prompt; otherwise resolve its server id as a scoped config")
    .option("--mcp-prompt-arg <name=value>", "give a declared MCP prompt argument; repeat for more", (pair: string, prior: string[] = []) => [...prior, pair]);
}

function explicitPromptConfig(path: string, workspace: string) {
  const absolute = resolve(path);
  if (lstatSync(absolute).isSymbolicLink()) throw new NativeMcpConfigError("An explicit MCP prompt config must be a regular file, with no symbolic link at the file path.");
  // Resolve the parent only. The bounded open must see the leaf as a symlink if it was exchanged after lstat.
  const physical = join(realpathSync.native(dirname(absolute)), basename(absolute));
  const folder = realpathSync.native(workspace);
  const projectRoots = new Set([projectRootForMcpConfig(absolute), projectRootForMcpConfig(physical)]
    .filter(root => root !== null).map(root => realpathSync.native(root)));
  const trustRoots = new Set(projectRoots);
  if (isWithin(workspace, absolute) || isWithin(folder, physical)) trustRoots.add(folder);
  if ([...trustRoots].some(root => !admitFolderContent(root).loaded)) {
    throw new NativeMcpConfigError("The MCP prompt config is in a folder this machine has not trusted. Review and trust the folder first.");
  }
  const loaded = loadNativeMcpConfiguration(physical, undefined, { noFollow: true });
  if ([...projectRoots].some(root => !scopedProjectSignatureValid(root, loaded, { noFollow: true }))) {
    throw new NativeMcpConfigError("This project MCP prompt config needs a valid BUNDLE signature over its exact bytes.");
  }
  return loaded;
}

type UsePrompt = (session: ComposedToolSession, signal: AbortSignal, opening: string, skill?: string) => Promise<string>;

export function prepareMcpPromptForRun(io: AgentLoopCliIo, options: PromptRunSelection, workspace: string): UsePrompt | null | undefined {
  const { mcpPrompt, mcpPromptConfig, mcpPromptArg } = options;
  if (mcpPrompt === undefined && mcpPromptConfig === undefined && mcpPromptArg === undefined) return undefined;
  try {
    if (mcpPrompt === undefined) throw new NativeMcpConfigError("--mcp-prompt-config and --mcp-prompt-arg require --mcp-prompt.");
    if (options.audioInput !== undefined || options.workflowPlan !== undefined || options.goalRounds !== undefined || options.plan || options.approvalMode === "plan") {
      throw new NativeMcpConfigError("--mcp-prompt requires a normal turn. Leave out audio input, workflows, goal rounds and plan mode.");
    }
    const operator = interactiveOperator({ workspace });
    if (!operator.ok) throw new NativeMcpConfigError(`Choose MCP prompts at an operator's terminal. Refused because ${operatorRefusalText(operator)}.`);
    if (process.env.AMC_NO_SIGN === "1") throw new NativeMcpConfigError("MCP prompt use requires signed session evidence. Unset AMC_NO_SIGN and try again.");
    const selection = parseNativeMcpPromptSelection(mcpPrompt, mcpPromptArg ?? []);
    const { config, sha256 } = mcpPromptConfig === undefined
      ? resolveScopedMcpSelection(workspace, [selection.serverId], scopedMcpDirs(workspace, options.credentialsHome), undefined, { noFollow: true }).entries[0]!
      : explicitPromptConfig(mcpPromptConfig, workspace);
    if (config.server.id !== selection.serverId) throw new NativeMcpConfigError("The MCP prompt name must start with the selected config's server ID.");
    return (session, signal, opening, skill) => useNativeMcpPrompt({ selection, configDigest: sha256, workspace, signal, session,
      prepareOpeningPrompt: async fencedText => {
        const prompt = [opening, fencedText].filter(Boolean).join("\n\n");
        const denied = await denyPromptByCommandHooks({ workspace, prompt, signal, sessionId: session.sessionId, completeMcpPrompt: true,
          ...(skill === undefined ? {} : { skill }), record: meta => session.recordProjectedEvidence({ eventType: "audit", payload: "", meta }) });
        if (denied !== undefined) throw new NativeMcpPromptRefused("hook", `prompt refused by hook: ${denied}`);
        return prompt;
      },
      resolveServer: async () => {
        const server = await resolveNativeMcpServer(config, { ...options, workspace });
        // A key can take its time (a password program waits for its person), so the list is asked again now.
        try { refuseKeptOffRequest(options, workspace); return server; }
        catch (error) { throw error instanceof McpKeptOff ? new NativeMcpPromptRefused("connection", error.message) : error; }
      } });
  } catch (error) {
    const message = error instanceof NativeMcpConfigError || error instanceof McpScopeError || error instanceof NativeMcpPromptRefused
      ? shownServerText(error.message, 768) : "The explicit MCP prompt config could not be read.";
    io.error(message); io.fail(); return null;
  }
}

export function reportMcpPromptRefused(io: AgentLoopCliIo, error: unknown): boolean {
  if (!(error instanceof NativeMcpPromptRefused)) return false;
  const context = error.sessionId === undefined ? "MCP prompt refused" : `MCP prompt refused in session ${shownServerText(error.sessionId)}`;
  io.error(`${context}. ${shownServerText(error.message, 768)}`); io.fail(); return true;
}

export async function showNativeMcpPrompts(io: AgentLoopCliIo, options: PromptCredentials & { readonly config: string; readonly authorize?: boolean; readonly json?: boolean },
  workspace: string, signal: AbortSignal): Promise<void> {
  if (options.authorize) throw new NativeMcpConfigError("Run --authorize separately before listing MCP prompts.");
  const loaded = explicitPromptConfig(options.config, workspace);
  const server = await resolveNativeMcpServer(loaded.config, { ...options, workspace });
  const prompts = await listNativeMcpPrompts(server, workspace, signal);
  if (options.json) { io.log(jsonForTerminal({ schemaVersion: 1, serverId: server.id, configSha256: loaded.sha256, prompts })); return; }
  if (prompts.length === 0) io.log(`MCP server ${server.id} listed no prompts.`);
  for (const prompt of prompts) {
    io.log(prompt.description === undefined ? prompt.name : `${prompt.name}  ${shownServerText(prompt.description, 1200)}`);
    for (const arg of prompt.arguments) io.log(`  ${arg.name}${arg.required ? " (required)" : ""}${arg.description === undefined ? "" : `  ${shownServerText(arg.description, 1200)}`}`);
  }
}

/** `--mcp` and `--no-mcp` contradict each other in either order. */
const BOTH_MCP = "--mcp and --no-mcp cannot be combined.";
export function collectMcp(value: string, previous: string[] | false = []): string[] {
  if (previous === false) throw new InvalidArgumentError(BOTH_MCP);
  return [...previous, value];
}
export function withoutMcp(_value: string, previous: string[] | false | undefined): false {
  if (Array.isArray(previous)) throw new InvalidArgumentError(BOTH_MCP);
  return false;
}
