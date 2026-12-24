import type { Command } from "commander";
import { isActionClass } from "../governor/actionCatalog.js";
import { loadNativeMcpConfiguration, nativeMcpSignIns } from "../setup/nativeMcpConfig.js";
import { jsonForTerminal, MCP_ADD_DEFAULT_CLASS, shownServerText } from "./mcpAddReview.js";
import { reviewAndAllowMcpServer, signInAtTerminal } from "./mcpAddReviewCli.js";
import { checkMcpServer, whyMcpFailed, type McpCheck } from "./mcpCheck.js";
import { McpReviewStopped, mcpRightsWords, signInForMcpTools } from "./mcpReviewSteps.js";
import { findScopedMcp, listScopedMcpConfigs, McpScopeError, scopedMcpDirs, type ScopedMcpConfig } from "./mcpScopes.js";
import { fail } from "./mcpScopesCli.js";
import { recordNativeMcpPinAudit } from "./nativeMcpAudit.js";
import { mcpInUse, switchMcp } from "./mcpUse.js";
import { covers } from "./oauth/discovery.js";
import { nativeMcpHttpEndpoint } from "./nativeMcpHttpTransport.js";

/** Its address, when it is a service that people sign in to. */
function serviceOf({ id, config: { server } }: ScopedMcpConfig): { readonly url: string; readonly origin: string } {
  if (server.transport !== "streamable-http") throw new McpScopeError(`${id} is a program on this computer. It has no sign-in in AMC.`);
  if (server.headerRefs !== undefined) throw new McpScopeError(`${id} gets a saved key and has no sign-in. To save another key: amc credentials set ${Object.values(server.headerRefs)[0]}`);
  return server;
}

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
  const saved = (name: string, workspace: string, home?: string): boolean => {
    try { findScopedMcp(workspace, name, scopedMcpDirs(workspace, home)); return true; } catch { return false; }
  };
  mcp.command("on <name>")
    .description("Start a saved MCP server with each new chat in this folder; with --must a chat does not start without it")
    .option("--must", "end the start of a chat when this server does not start")
    .option("--credentials-home <dir>", "AMC home for the user scope")
    .action((name: string, opts: { must?: boolean; credentialsHome?: string }) => {
      try {
        const workspace = process.cwd(), { id, scope, here } = findScopedMcp(workspace, name, scopedMcpDirs(workspace, opts.credentialsHome));
        if (here !== "allowed") throw new McpScopeError(`${id} ${here === "changed" ? "changed since your yes" : "is not allowed in this folder yet"}. Look at its tools first: amc mcp review ${id}`);
        switchMcp(workspace, `${scope}:${id}`, opts.must ? "must" : "on", opts.credentialsHome);
        console.log(`${id} is on in this folder${opts.must ? ", and a chat does not start without it" : ""}. Start a chat: amc chat`);
      } catch (error) { fail(error, false); }
    });
  mcp.command("off <name>")
    .description("Stop starting a saved MCP server with each new chat in this folder; your yes to its tools stays")
    .option("--credentials-home <dir>", "AMC home for the user scope")
    .action((name: string, opts: { credentialsHome?: string }) => {
      try {
        const workspace = process.cwd(), use = mcpInUse(workspace, opts.credentialsHome);
        // Also one whose file is gone. A list that AMC cannot read is refused by the switch itself.
        const listed = use === "damaged" ? [] : Object.keys(use).filter(entry => entry === name || entry.endsWith(`:${name}`));
        if (listed.length > 1) throw new McpScopeError(`${name} is on twice. Say which one: amc mcp off project:${name} or amc mcp off user:${name}`);
        const entry = listed[0] ?? (({ scope, id }) => `${scope}:${id}`)(findScopedMcp(workspace, name, scopedMcpDirs(workspace, opts.credentialsHome)));
        const { recorded } = switchMcp(workspace, entry, "off", opts.credentialsHome), id = entry.slice(entry.indexOf(":") + 1);
        console.log(`${id} is off in this folder.${saved(entry, workspace, opts.credentialsHome) ? ` Your yes to its tools stays. On again: amc mcp on ${id}` : ""}`);
        if (!recorded) console.error("AMC could not write that into its record (is the vault unlocked? amc vault unlock).");
      } catch (error) { fail(error, false); }
    });
  mcp.command("login <name>")
    .description("Sign in to the service behind a saved MCP server, in your browser")
    .option("--credentials-home <dir>", "AMC home for the user scope and the sign-in")
    .action(async (name: string, opts: { credentialsHome?: string }) => {
      try {
        const workspace = process.cwd(), dirs = scopedMcpDirs(workspace, opts.credentialsHome), entry = findScopedMcp(workspace, name, dirs), { id, here, config } = entry;
        const service = serviceOf(entry);
        if (process.stdin.isTTY !== true) throw new McpScopeError(`A person has to sign in: run amc mcp login ${id} in a terminal.`);
        // The yes to its tools comes with the sign-in part of the settings, so the look does both.
        if (here !== "allowed" || !("auth" in config.server)) throw new McpScopeError(`${id} ${here === "changed" ? "changed since your yes" : here === "not-yet" ? "is not allowed in this folder yet" : "was added without a sign-in"}. Look at its tools, and sign in on the way: amc mcp review ${id}`);
        const { catalog } = await signInForMcpTools({ workspace, dirs, scope: entry.scope, config, ...(opts.credentialsHome === undefined ? {} : { credentialsHome: opts.credentialsHome }) }, signInAtTerminal(id));
        console.log(`You are signed in to ${id} (${new URL(service.url).host}).${catalog.digest === config.expectedCatalogDigest ? " Its tools are the ones you allowed." : ` Its tools changed since your yes: amc mcp review ${id}`}`);
      } catch (error) {
        if (!(error instanceof McpReviewStopped)) return fail(error, false);
        fail(new McpScopeError(error.step === "record" ? "AMC could not write its record, so it asked for no sign-in (is the vault unlocked? amc vault unlock)." : `You are not signed in. ${whyMcpFailed(error.cause)}`), false);
      }
    });
  mcp.command("logout <name>")
    .description("Forget the sign-in for a saved MCP server on this computer; works without a network")
    .option("--credentials-home <dir>", "AMC home for the user scope and the sign-in")
    .action(async (name: string, opts: { credentialsHome?: string }) => {
      try {
        const workspace = process.cwd(), dirs = scopedMcpDirs(workspace, opts.credentialsHome), entry = findScopedMcp(workspace, name, dirs), { id } = entry;
        const service = serviceOf(entry), endpoint = nativeMcpHttpEndpoint(service.url, service.origin), signIns = nativeMcpSignIns({ workspace, ...opts });
        const resources = await signIns.resourcesFor(endpoint);
        if (resources.length === 0) { console.log(`You are not signed in to ${id}.`); return; }
        const others = listScopedMcpConfigs(workspace, dirs).entries.filter(other => other.path !== entry.path && other.config.server.transport === "streamable-http"
          && other.config.server.auth !== undefined && resources.some(resource => covers(new URL((other.config.server as { url: string }).url), resource)));
        if (others.length > 0) console.log(`${others.map(other => other.id).join(", ")} use${others.length === 1 ? "s" : ""} the same sign-in, so it ends there too.`);
        const gone = await signIns.remove(endpoint);
        try { recordNativeMcpPinAudit(workspace, { serverId: id, status: "signed-out", reason: mcpRightsWords(service.url, [...new Set(gone.flatMap(({ scopes }) => scopes))]) }); }
        catch { throw new McpScopeError(`You are signed out of ${id}, but AMC could not write that into its record (is the vault unlocked? amc vault unlock).`); }
        console.log(`You are signed out of ${id} on this computer. The service may still list AMC in your account there; you can remove it on its page.`);
      } catch (error) { fail(error, false); }
    });
  mcp.command("test [name]")
    .description("Start the MCP servers that this folder allows, or one of them, and say which work and why one does not")
    .option("--credentials-home <dir>", "AMC home for the user scope").option("--json", "machine-readable output")
    .action(async (name: string | undefined, opts: { credentialsHome?: string; json?: boolean }) => {
      try {
        const workspace = process.cwd(), dirs = scopedMcpDirs(workspace, opts.credentialsHome);
        const { entries, problems } = name === undefined ? listScopedMcpConfigs(workspace, dirs) : { entries: [findScopedMcp(workspace, name, dirs)], problems: [] };
        const checks: McpCheck[] = [];
        for (const entry of entries) {
          const check = await checkMcpServer(workspace, entry, opts.credentialsHome);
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
