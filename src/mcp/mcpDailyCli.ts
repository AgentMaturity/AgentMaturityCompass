import type { Command } from "commander";
import { isActionClass } from "../governor/actionCatalog.js";
import { loadNativeMcpConfiguration } from "../setup/nativeMcpConfig.js";
import { earlierYes, jsonForTerminal, savedStart, shownServerText } from "./mcpAddReview.js";
import { reviewAndAllowMcpServer, signInAtTerminal } from "./mcpAddReviewCli.js";
import { registerMcpBringCommand } from "./mcpBringCli.js";
import { MCP_NOT_RECORDED, mcpServiceOf, signInMcpByName, switchMcpEverywhereByName, switchMcpOffByName, switchMcpOnByName } from "./mcpByName.js";
import { checkMcpServer, type McpCheck } from "./mcpCheck.js";
import { startingKind } from "./mcpLook.js";
import { findScopedMcp, listScopedMcpConfigs, McpScopeError, scopedMcpDirs } from "./mcpScopes.js";
import { fail } from "./mcpScopesCli.js";
import { planMcpSignOut } from "./mcpSignOut.js";
import { mcpKeptOff } from "./mcpUse.js";
import { registerMcpUsesCommand } from "./mcpUses.js";

/** The short commands for a server that is saved already. Each takes the server's name, or `project:name` and `user:name` when both places have one. */
export function registerMcpDailyCommands(mcp: Command): void {
  mcp.command("review <name>")
    .description("Look at the tools of a saved MCP server and allow them in this folder, also after it changed")
    .option("--tool <name>", "allow only this tool of the server; repeatable", (value: string, previous: string[] = []) => [...previous, value])
    .option("--action-class <class>", "how AMC treats every allowed tool (default: as at your last yes)")
    .option("--pages", "also let your AI read the pages that the server offers, without the question")
    .option("--allow-unpinned", "acknowledge that a runner can fetch or select executable code AMC cannot pin")
    .option("--credentials-home <dir>", "AMC home for the user scope").option("--yes", "allow the tools without the question (they are still printed)")
    .option("--json", "machine-readable output")
    .action(async (name: string, opts: { tool?: string[]; pages?: boolean; actionClass?: string; allowUnpinned?: boolean; credentialsHome?: string; yes?: boolean; json?: boolean }) => {
      try {
        const workspace = process.cwd(), dirs = scopedMcpDirs(workspace, opts.credentialsHome);
        const entry = findScopedMcp(workspace, name, dirs), file = loadNativeMcpConfiguration(entry.path, entry.sha256, { noFollow: true });
        const { id, scope, path, here, signatureValid } = entry, saved = { file, signatureValid }, { pin, grants = [] } = earlierYes(scope, saved), config = savedStart(scope, saved);
        if (opts.actionClass !== undefined && !isActionClass(opts.actionClass)) throw new McpScopeError(`--action-class ${JSON.stringify(opts.actionClass)} is not an action class (READ_ONLY, WRITE_LOW, WRITE_HIGH, ...).`);
        const otherTools = opts.tool !== undefined && (opts.tool.length !== grants.length || opts.tool.some(tool => !grants.some(grant => grant.name === tool)));
        const asSaved = !otherTools && !(opts.pages === true && !grants.some(grant => grant.name === "resources/read")) && (opts.actionClass === undefined || grants.every(grant => grant.actionClass === opts.actionClass));
        // Other tools mean other bytes, and those would take away the yes that the other folders gave.
        if (scope === "user" && pin && !asSaved) {
          throw new McpScopeError(`${id} is saved only for you, with ${grants.length} tool${grants.length === 1 ? "" : "s"}. To allow other tools here, add it for this folder under another name.`);
        }
        if (opts.yes !== true && (process.stdin.isTTY !== true || opts.json === true)) {
          throw new McpScopeError(`Nothing was allowed. A person has to look at the tools: run amc mcp review ${id} in a terminal. In a script, --yes allows them unseen.`);
        }
        if (config.server.transport !== "streamable-http" && opts.json !== true) console.error("This program runs with your rights. It can read files outside this folder and use the network.");
        await reviewAndAllowMcpServer({ workspace, dirs, scope, path, config, only: otherTools || !pin ? opts.tool : undefined, ...(opts.pages === true ? { pages: true } : {}),
          actionClass: opts.actionClass ?? startingKind(workspace), ...(opts.actionClass === undefined ? { kinds: grants } : {}), yes: opts.yes === true, json: opts.json === true,
          // Who said yes to a package runner once has read what that means. The warning stands there each time.
          allowUnpinned: opts.allowUnpinned === true || pin?.launch?.kind === "acknowledged-unpinned", allowUnchangedSubset: pin?.allowUnchangedSubset === true,
          ...(opts.credentialsHome === undefined ? {} : { credentialsHome: opts.credentialsHome }), again: { ...saved, allowed: here === "allowed", asSaved, here } });
      } catch (error) { fail(error, opts.json === true); }
    });
  mcp.command("on <name>")
    .description("Start a saved MCP server with each new chat in this folder; with --must a chat does not start without it")
    .option("--must", "end the start of a chat when this server does not start")
    .option("--everywhere", "take back that it is off in all folders; each folder then counts as before")
    .option("--credentials-home <dir>", "AMC home for the user scope")
    .action((name: string, opts: { must?: boolean; everywhere?: boolean; credentialsHome?: string }) => {
      try {
        if (opts.everywhere) { console.log(`${switchMcpEverywhereByName(process.cwd(), name, false, opts.credentialsHome).id} is no longer off in all folders. It is on where it was on before.`); return; }
        const { id } = switchMcpOnByName(process.cwd(), name, opts.must === true, opts.credentialsHome);
        console.log(`${id} is on in this folder${opts.must ? ", and a chat does not start without it" : ""}. Start a chat: amc chat`);
      } catch (error) { fail(error, false); }
    });
  mcp.command("off <name>")
    .description("Stop starting a saved MCP server with each new chat in this folder; your yes to its tools stays")
    .option("--everywhere", "off in all folders, whatever a folder says")
    .option("--credentials-home <dir>", "AMC home for the user scope")
    .action((name: string, opts: { everywhere?: boolean; credentialsHome?: string }) => {
      try {
        if (opts.everywhere) {
          const { id, recorded } = switchMcpEverywhereByName(process.cwd(), name, true, opts.credentialsHome);
          console.log(`${id} is off in all folders. Your yes to its tools stays. Back again: amc mcp on ${id} --everywhere`);
          if (!recorded) console.error(MCP_NOT_RECORDED);
          return;
        }
        const { id, saved, recorded } = switchMcpOffByName(process.cwd(), name, opts.credentialsHome);
        console.log(`${id} is off in this folder.${saved ? ` Your yes to its tools stays. On again: amc mcp on ${id}` : ""}`);
        if (!recorded) console.error(MCP_NOT_RECORDED);
      } catch (error) { fail(error, false); }
    });
  mcp.command("login <name>")
    .description("Sign in to the service behind a saved MCP server, in your browser")
    .option("--credentials-home <dir>", "AMC home for the user scope and the sign-in")
    .action(async (name: string, opts: { credentialsHome?: string }) => {
      try {
        console.log(await signInMcpByName(process.cwd(), name, id => {
          if (process.stdin.isTTY !== true) throw new McpScopeError(`A person has to sign in: run amc mcp login ${id} in a terminal.`);
          return signInAtTerminal(id);
        }, opts.credentialsHome));
      } catch (error) { fail(error, false); }
    });
  mcp.command("logout <name>")
    .description("Forget the sign-in for a saved MCP server on this computer; works without a network")
    .option("--credentials-home <dir>", "AMC home for the user scope and the sign-in")
    .action(async (name: string, opts: { credentialsHome?: string }) => {
      try {
        const workspace = process.cwd(), dirs = scopedMcpDirs(workspace, opts.credentialsHome), entry = findScopedMcp(workspace, name, dirs), { id } = entry;
        mcpServiceOf(entry);
        const signIn = await planMcpSignOut(workspace, entry, opts.credentialsHome);
        if (signIn === null) { console.log(`You are not signed in to ${id}.`); return; }
        const { others } = signIn;
        if (others.length > 0) console.log(`${others.join(", ")} use${others.length === 1 ? "s" : ""} the same sign-in, so it ends there too.`);
        if (!(await signIn.end()).recorded) throw new McpScopeError(`You are signed out of ${id}, but AMC could not write that into its record (is the vault unlocked? amc vault unlock).`);
        console.log(`You are signed out of ${id} on this computer. The service may still list AMC in your account there; you can remove it on its page.`);
      } catch (error) { fail(error, false); }
    });
  registerMcpUsesCommand(mcp);
  registerMcpBringCommand(mcp);
  mcp.command("test [name]")
    .description("Start the MCP servers that this folder allows, or one of them, and say which work and why one does not")
    .option("--credentials-home <dir>", "AMC home for the user scope").option("--json", "machine-readable output")
    .action(async (name: string | undefined, opts: { credentialsHome?: string; json?: boolean }) => {
      try {
        const workspace = process.cwd(), dirs = scopedMcpDirs(workspace, opts.credentialsHome);
        const { entries, problems } = name === undefined ? listScopedMcpConfigs(workspace, dirs) : { entries: [findScopedMcp(workspace, name, dirs)], problems: [] };
        const checks: McpCheck[] = [];
        for (const entry of entries) {
          // Without a name, one that its person keeps off is not started. With its name, the person asked for this one.
          const kept = name === undefined && entry.here === "allowed" ? mcpKeptOff(`${entry.scope}:${entry.id}`, opts.credentialsHome) : null;
          const check: McpCheck = kept === null ? await checkMcpServer(workspace, entry, opts.credentialsHome) : { id: entry.id, scope: entry.scope, state: "not-allowed",
            says: kept.code === "mcp-off-everywhere" ? `is off in all folders, so AMC did not start it. To try it anyway: amc mcp test user:${entry.id}`
              : "was not started, because AMC cannot read which tool programs are off in all folders. What to do: amc mcp list" };
          checks.push(check);
          if (opts.json !== true) console.log(`${check.id} ${check.says}`);
        }
        // What a program said goes to a person, not into an answer that another program reads.
        if (opts.json) console.log(jsonForTerminal({ ok: checks.every(check => check.state === "works"), servers: checks.map(({ says, ...check }) => check.state === "failed" ? check : { ...check, says }) }));
        else if (entries.length === 0 && problems.length === 0) console.log("No tool programs yet. Add one: amc mcp add <name> https://… or amc mcp add <name> -- <its start command>");
        for (const problem of problems) console.error(`AMC could not read ${shownServerText(problem.path, 4096)}.`);
        // Not allowed here is no fault, except when somebody asked for just this one.
        if (problems.length > 0 || checks.some(check => check.state !== "works" && (name !== undefined || check.state !== "not-allowed"))) process.exitCode = 1;
      } catch (error) { fail(error, opts.json === true); }
    });
}
