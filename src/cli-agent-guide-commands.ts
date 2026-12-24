/**
 * The `agent-loop guide` and `agent-loop mcp-catalog` commands: local inspection
 * that writes nothing and calls no provider. Split out of cli-agent-commands.ts,
 * which sits at the 800-line new-file cap; behaviour is unchanged.
 */
import type { Command } from "commander";
import { inspectNativeFirstUse, NATIVE_FIRST_USE_PROVIDER_LIST, renderNativeFirstUseGuide, type NativeFirstUseOptions } from "./setup/nativeFirstUseGuide.js";
import { NativeMcpConfigError } from "./setup/nativeMcpConfig.js";
import type { AgentLoopCliIo } from "./cli-agent-options.js";
import { registerCompletionCommand } from "./cli-agent-completion.js";
import { reportMcpPromptRefused, showNativeMcpPrompts } from "./cli/nativeMcpPromptOptions.js";

export function selectedAgentOption(command: Command): string | undefined {
  return command.opts<{ agent?: string }>().agent ?? command.optsWithGlobals<{ agent?: string }>().agent;
}

export function registerAgentGuideCommands(group: Command, io: AgentLoopCliIo): void {
  if (group.parent !== null) registerCompletionCommand(group.parent, io);
  group
    .command("guide")
    .option("--agent <id>", "agent identity; defaults to AMC_AGENT_ID, the current agent, then default")
    .description("Inspect local setup without writes or provider calls and show the next native task command")
    .option("--provider <id>", `choose ${NATIVE_FIRST_USE_PROVIDER_LIST} (local demonstration)`)
    .option("--model <model>", "your model ID; required for a real provider")
    .option("--base-url <origin>", "explicit HTTP(S) provider origin; no embedded credentials, and a path only for the OpenAI-compatible routes")
    .option("--credential <ref>", "credential reference name, never a key value")
    .option("--credentials-home <dir>", "same credential home as agent-loop run")
    .option("--credentials-file <path>", "same explicit credential file as agent-loop run")
    .option("--json", "Output local inspection status and structured next-action argv")
    .action(async (opts: Omit<NativeFirstUseOptions, "workspace" | "env" | "userEnvPath"> & { agent?: string; json?: boolean }, command: Command) => {
      const guide = await inspectNativeFirstUse({ ...opts, agentId: selectedAgentOption(command), workspace: process.cwd() });
      io.log(opts.json ? JSON.stringify(guide, null, 2) : renderNativeFirstUseGuide(guide));
      if (guide.status === "blocked") io.fail();
    });

  group
    .command("mcp-catalog")
    .description("Connect to an explicitly configured stdio or Streamable HTTP MCP server, report its catalog, and disconnect")
    .requiredOption("--config <path>", "operator-authored MCP JSON config; envRefs/headerRefs hold references, never literal credentials")
    .option("--credentials-home <dir>", "credential home used to resolve explicit server credential references")
    .option("--credentials-file <path>", "explicit credential file used to resolve server credential references")
    .option("--json", "Output the discovered catalog and exact generated allowlist names")
    .option("--prompts", "list prompt names and arguments for this server; no prompt is used or tool granted")
    .option("--authorize", "interactively authorize an OAuth (auth.kind oauth2) HTTP server: prints the authorization URL, stores the grant, then reads the catalog")
    .option("--diagnostics", "on failure, print the server's scrubbed, bounded stderr and logging tail to stderr (operator use only)")
    .action(async (opts: { config: string; credentialsHome?: string; credentialsFile?: string; json?: boolean; authorize?: boolean; diagnostics?: boolean; prompts?: boolean }) => {
      const controller = new AbortController();
      const cancel = () => controller.abort();
      process.on("SIGINT", cancel);
      try {
        if (opts.prompts) { await showNativeMcpPrompts(io, opts, process.cwd(), controller.signal); return; }
        const { authorizeNativeMcpCatalog, loadNativeMcpConfiguration, resolveNativeMcpServer } = await import("./setup/nativeMcpConfig.js");
        const { discoverNativeMcpCatalog, nativeMcpToolName } = await import("./mcp/nativeMcpClient.js");
        const loaded = loadNativeMcpConfiguration(opts.config);
        const workspace = process.cwd();
        const { server, catalog } = opts.authorize
          // The URL goes to stderr so --json output stays parseable; no browser is opened.
          ? await authorizeNativeMcpCatalog(loaded.config, { ...opts, workspace, signal: controller.signal,
            onAuthorizationUrl: url => io.error(`Open this URL in a browser to authorize AMC for this MCP server:\n${url}`) })
          : await (async () => {
            const resolved = await resolveNativeMcpServer(loaded.config, { ...opts, workspace });
            return { server: resolved, catalog: await discoverNativeMcpCatalog(resolved, workspace, controller.signal) };
          })();
        const { reviewedMcpCatalogPin } = await import("./mcp/nativeMcpReviewPin.js");
        const receipt = {
          schemaVersion: 1, serverStarted: true, configSha256: loaded.sha256,
          ...catalog,
          ...(server.transport === "streamable-http" ? { pin: { catalog: reviewedMcpCatalogPin(catalog) } } : {}),
          auth: server.transport === "streamable-http" ? server.auth ?? null : null,
          allowlistNames: catalog.tools.map(tool => ({ remoteName: tool.name, amcToolName: nativeMcpToolName(catalog.serverId, tool.name) })),
          grantsCreated: false,
          next: "Review every tool schema. To allow the tools in one step, use amc mcp add (it shows this catalog and asks). By hand: put expectedCatalogDigest and grants (name and actionClass per tool) at the top level of the config, next to server; add each amcToolName with the same actionClass, and tool_search as READ_ONLY, to .amc/tools.yaml; run amc tools sign. Run requires --tools workspace and --approve-tools; no policy was changed."
        };
        if (!opts.json) io.log("MCP catalog discovered; the configured server has been disposed. This command executed a local program and created no tool grants.");
        // Tool names, descriptions and instructions are the server's text: bidi and other hidden characters are escaped too.
        const { jsonForTerminal } = await import("./mcp/mcpAddReview.js");
        io.log(jsonForTerminal(receipt));
      } catch (error) {
        if (reportMcpPromptRefused(io, error)) return;
        // These classes carry fixed local diagnostics only, never server or network text.
        const fixed = error instanceof NativeMcpConfigError || (error instanceof Error && ["NativeMcpHttpRefused", "NativeMcpProtocolRefused"].includes(error.name));
        io.error(fixed ? (error as Error).message : "MCP discovery failed or was cancelled. Check the explicit config and credential references; no catalog or grant is accepted.");
        if (opts.diagnostics) {
          const { nativeMcpFailureDiagnostics } = await import("./mcp/nativeMcpClient.js");
          const tail = nativeMcpFailureDiagnostics(error);
          io.error(tail ? `MCP server diagnostics (scrubbed, last 16 KiB):\n${tail}` : "MCP server produced no diagnostics.");
        }
        io.fail();
      } finally { process.removeListener("SIGINT", cancel); }
    });
}
