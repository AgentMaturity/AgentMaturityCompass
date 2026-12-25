import { Option, type Command } from "commander";
import { isActionClass } from "../governor/actionCatalog.js";
import { toolNamesTaken } from "../importers/bringMcp.js";
import type { NativeMcpConfiguration } from "../setup/nativeMcpConfig.js";
import type { ActionClass } from "../types.js";
import { mcpFromLine, mcpFromText, type McpTyped, type McpWanted } from "./mcpAddLine.js";
import { shownServerText } from "./mcpAddReview.js";
import { reviewAndAllowMcpServer } from "./mcpAddReviewCli.js";
import { startingKind } from "./mcpLook.js";
import { mcpConfigForEveryFolder } from "./mcpReviewSteps.js";
import { McpScopeError, scopedMcpDirs, writeScopedMcpConfig, type McpScope } from "./mcpScopes.js";
import { fail, scopeOf } from "./mcpScopesCli.js";
import { READY_SERVERS } from "./readyServers.js";

/**
 * `amc mcp add`. At a terminal, or with `--yes`, it is one confirmed step (mcpAddReviewCli.ts): it starts the server, shows
 * its tools, and only on a yes writes the reviewed file, adds the tools to the signed allowlist and signs the file. Without a
 * terminal and without `--yes` it writes an UNREVIEWED file, which nothing can use before `amc mcp review <name>`.
 */
const collect = (value: string, previous: string[] = []) => [...previous, value];
interface AddOptions extends McpTyped { from?: string; scope?: string; credentialsHome?: string; force?: boolean; actionClass?: string; tool?: string[];
  yes?: boolean; json?: boolean; pages?: boolean; allowUnpinned?: boolean; allowUnchangedSubset?: boolean }

async function addOne({ id, server, notes }: McpWanted, scope: McpScope, actionClass: ActionClass, opts: AddOptions): Promise<void> {
  const workspace = process.cwd(), dirs = scopedMcpDirs(workspace, opts.credentialsHome), typed: NativeMcpConfiguration = { schemaVersion: 1, server };
  const config = scope === "user" ? mcpConfigForEveryFolder(typed, workspace) : typed;
  const review = opts.yes === true || (process.stdin.isTTY === true && opts.json !== true);
  if (opts.allowUnchangedSubset && !review) throw new McpScopeError("--allow-unchanged-subset requires a terminal review or --yes.");
  for (const note of notes) console.error(shownServerText(note, 400));
  if (server.transport !== "streamable-http") {
    console.error(`Local MCP server ${scope}:${id} runs unconfined during discovery and use. It can access files outside the workspace and use the network with your account's permissions.`);
  }
  // When it reviews, nothing is written until the person says yes, so an existing reviewed server keeps working.
  const written = writeScopedMcpConfig(dirs, scope, config, opts.force === true, review);
  if (review) {
    await reviewAndAllowMcpServer({ workspace, dirs, scope, config, path: written.path, actionClass, only: opts.tool, ...(opts.pages === true ? { pages: true } : {}), yes: opts.yes === true, json: opts.json === true,
      allowUnpinned: opts.allowUnpinned === true, allowUnchangedSubset: opts.allowUnchangedSubset === true, ...(opts.credentialsHome === undefined ? {} : { credentialsHome: opts.credentialsHome }) });
    return;
  }
  const next = [`Look at its tools and allow them: amc mcp review ${id} in a terminal; or read its tools first with amc agent-loop mcp-catalog --config ${written.path}, then amc mcp review ${id} --yes.`,
    `Or by hand: amc agent-loop mcp-catalog --config ${written.path}; then put "expectedCatalogDigest" and "grants" at the top level of the file (next to "server", not inside it); add each generated tool name and tool_search (READ_ONLY) to .amc/tools.yaml and run amc tools sign.`,
    ...(scope === "project" ? [`Sign it: amc mcp sign ${id} --scope project --expect-digest <sha256 from amc mcp list>`] : []), `Use it: amc agent-loop chat --mcp ${id} --tools workspace --approve-tools <the action class of its grants>`];
  if (opts.json) console.log(JSON.stringify({ ok: true, id, scope, ...written, reviewed: false, next }, null, 2));
  else console.log([`Wrote ${written.path} (sha256 ${written.sha256}); not yet reviewed.`, ...next.map(line => `- ${line}`)].join("\n"));
}

export function registerMcpAddCommand(mcp: Command): void {
  mcp.command("add [name] [command...]")
    .description("Add an MCP server by its address or its start command, look at its tools and allow them after you type yes; without a terminal it is saved unreviewed")
    .option("-s, --scope <scope>", "user: only for you, in every folder (default); project: for this folder (.amc/mcp)")
    .option("--from <text or file>", "take the settings from the text on the web page of a service ({\"mcpServers\": …}), or from a file with it")
    .option("-t, --transport <kind>", "stdio (a program on this computer) or http; AMC sees it from the address or the command")
    .option("--url <url>", "the address, instead of writing it after the name").option("--origin <origin>", "origin that the address must stay on (default: its own)")
    .option("--client-id <id>", "client ID that the service gave you for its sign-in")
    .option("--env-ref <NAME=credentialRef>", "for a program: a variable that gets a key saved with amc credentials; repeatable", collect)
    .option("--header-ref <Name=credentialRef>", "for an address: a header that gets a key saved with amc credentials; repeatable", collect)
    .option("--not-a-key", "the start command holds nothing secret, although a part of it looks like a key")
    .option("--timeout-ms <n>", "per-request timeout")
    .option("--credentials-home <dir>", "AMC home for the user scope").option("--force", "replace an existing file or create a cross-scope collision")
    .option("--action-class <class>", "how AMC treats every allowed tool (default: WRITE_HIGH, or WRITE_LOW while too few people here can say yes to that; each call asks for approval); READ_ONLY only for a server you know only reads")
    .option("--tool <name>", "allow only this tool of the server; repeatable (default: all of its tools). With a kind of its own: list_notes:READ_ONLY", collect)
    .option("--pages", "also let your AI read the pages that the server offers, without the question")
    .option("--allow-unpinned", "acknowledge that a runner can fetch or select executable code AMC cannot pin")
    .option("--allow-unchanged-subset", "after catalog drift, offer only the unchanged granted tools (recorded in the signed review)")
    .option("--yes", "allow the tools without the question (the review is still printed); without a terminal and without --yes the file is written unreviewed")
    .option("--json", "machine-readable output")
    // Other assistants take a key in these two. AMC takes them only to say where a key goes instead.
    .addOption(new Option("-H, --header <text>").argParser(collect).hideHelp()).addOption(new Option("-e, --env <text>").argParser(collect).hideHelp())
    .action(async (id: string | undefined, command: string[], opts: AddOptions) => {
      try {
        // The id becomes the server's name in the signed tool policy, which takes only lowercase ids.
        if (id !== undefined && !/^[a-z0-9][a-z0-9_-]{0,31}$/.test(id)) throw new McpScopeError(`${JSON.stringify(id)} cannot be a server id: use a lowercase id (1 to 32 lowercase letters, digits, _ or -, starting with a letter or digit).`);
        if (id === undefined && opts.from === undefined) throw new McpScopeError(`Give it a name and its address or its start command: amc mcp add wiki https://… or amc mcp add notes -- node server.mjs. These need only their name: ${READY_SERVERS.map(one => one.id).join(", ")}.`);
        if (opts.from !== undefined && (command.length > 0 || opts.url !== undefined)) throw new McpScopeError("--from holds the address or the start command already. Leave the other one out.");
        const beside = opts.from === undefined ? [] : ([["--transport", opts.transport], ["--origin", opts.origin], ["--client-id", opts.clientId], ["--env-ref", opts.envRef], ["--header-ref", opts.headerRef],
          ["--header", opts.header], ["--env", opts.env], ["--timeout-ms", opts.timeoutMs], ["--not-a-key", opts.notAKey]] as const).flatMap(([flag, value]) => value === undefined ? [] : [flag]);
        if (beside.length > 0) throw new McpScopeError(`${beside.join(" and ")} ${beside.length === 1 ? "does" : "do"} not go with --from, which takes everything from the text. Write the whole line instead: amc mcp add <name> https://… or amc mcp add <name> -- <its start line>, with the options before the --.`);
        const dirs = scopedMcpDirs(process.cwd(), opts.credentialsHome);
        const { wanted, left } = opts.from === undefined ? { wanted: [mcpFromLine(id!, command, opts)], left: [] } : mcpFromText(opts.from, id, opts.force === true ? new Set() : toolNamesTaken(dirs));
        const actionClass = opts.actionClass ?? startingKind(process.cwd());
        if (!isActionClass(actionClass)) throw new McpScopeError(`--action-class ${JSON.stringify(actionClass)} is not an action class (READ_ONLY, WRITE_LOW, WRITE_HIGH, ...).`);
        const scope = scopeOf(opts.scope ?? "user");
        if (wanted.length > 1 && (opts.json || opts.tool)) throw new McpScopeError(`There are ${wanted.length} tool programs in this text. ${opts.json ? "--json" : "--tool"} takes one at a time.`);
        for (const { name, why } of left) { console.error(`${shownServerText(name, 80)} was not added. ${why}`); process.exitCode = 1; }
        // One after the other, each with its own yes. A no to one is no answer for the next.
        for (const one of wanted) {
          if (wanted.length > 1) console.error(`\n${one.id}`);
          await addOne(one, scope, actionClass, opts);
        }
      } catch (error) { fail(error, opts.json === true); }
    });
}
