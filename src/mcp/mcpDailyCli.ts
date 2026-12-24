import type { Command } from "commander";
import { isActionClass } from "../governor/actionCatalog.js";
import { loadNativeMcpConfiguration } from "../setup/nativeMcpConfig.js";
import { MCP_ADD_DEFAULT_CLASS } from "./mcpAddReview.js";
import { reviewAndAllowMcpServer } from "./mcpAddReviewCli.js";
import { findScopedMcp, McpScopeError, scopedMcpDirs } from "./mcpScopes.js";
import { fail } from "./mcpScopesCli.js";

/** The short commands for a server that is saved already. Each takes the server's name, or `project:name` and `user:name` when both places have one. */
export function registerMcpDailyCommands(mcp: Command): void {
  mcp.command("review <name>")
    .description("Look at the tools of a saved MCP server and allow them in this folder, also after it changed")
    .option("--tool <name>", "allow only this tool of the server; repeatable", (value: string, previous: string[] = []) => [...previous, value])
    .option("--action-class <class>", "how AMC treats every allowed tool (default: as at your last yes)")
    .option("--allow-unpinned", "acknowledge that a runner can fetch or select executable code AMC cannot pin")
    .option("--credentials-home <dir>", "AMC home for the user scope").option("--yes", "allow the tools without the question (they are still printed)")
    .option("--json", "machine-readable output")
    .action(async (name: string, opts: { tool?: string[]; actionClass?: string; allowUnpinned?: boolean; credentialsHome?: string; yes?: boolean; json?: boolean }) => {
      try {
        const workspace = process.cwd(), dirs = scopedMcpDirs(workspace, opts.credentialsHome);
        const entry = findScopedMcp(workspace, name, dirs), file = loadNativeMcpConfiguration(entry.path, entry.sha256, { noFollow: true });
        const { id, scope, path, here } = entry, { pin, grants = [], schemaVersion, server } = file.config, before = grants[0]?.actionClass;
        if (opts.actionClass !== undefined && !isActionClass(opts.actionClass)) throw new McpScopeError(`--action-class ${JSON.stringify(opts.actionClass)} is not an action class (READ_ONLY, WRITE_LOW, WRITE_HIGH, ...).`);
        const otherTools = opts.tool !== undefined && (opts.tool.length !== grants.length || opts.tool.some(tool => !grants.some(grant => grant.name === tool)));
        const asSaved = !otherTools && (opts.actionClass === undefined || grants.every(grant => grant.actionClass === opts.actionClass));
        // Other tools mean other bytes, and those would take away the yes that the other folders gave.
        if (scope === "user" && pin && !asSaved) {
          throw new McpScopeError(`${id} is saved only for you, with ${grants.length} tool${grants.length === 1 ? "" : "s"}. To allow other tools here, add it for this folder under another name.`);
        }
        if (opts.yes !== true && (process.stdin.isTTY !== true || opts.json === true)) {
          throw new McpScopeError(`Nothing was allowed. A person has to look at the tools: run amc mcp review ${id} in a terminal. In a script, --yes allows them unseen.`);
        }
        if (server.transport !== "streamable-http" && opts.json !== true) console.error("This program runs with your rights. It can read files outside this folder and use the network.");
        await reviewAndAllowMcpServer({ workspace, dirs, scope, path, config: { schemaVersion, server }, only: otherTools || !pin ? opts.tool : undefined,
          actionClass: opts.actionClass ?? before ?? MCP_ADD_DEFAULT_CLASS, yes: opts.yes === true, json: opts.json === true,
          // Who said yes to a package runner once has read what that means. The warning stands there each time.
          allowUnpinned: opts.allowUnpinned === true || pin?.launch?.kind === "acknowledged-unpinned", allowUnchangedSubset: pin?.allowUnchangedSubset === true,
          ...(opts.credentialsHome === undefined ? {} : { credentialsHome: opts.credentialsHome }), again: { file, allowed: here === "allowed", asSaved } });
      } catch (error) { fail(error, opts.json === true); }
    });
}
