import { existsSync } from "node:fs";
import type { Command } from "commander";
import { isActionClass } from "../governor/actionCatalog.js";
import { prepareFileSignatureWithAuditor } from "../org/orgSigner.js";
import { loadNativeMcpConfiguration, mcpSignaturePath, NativeMcpConfigError, nativeMcpConfigurationBytes, recordAcceptedMcpBinding, recordProjectMcpReview, type NativeMcpConfiguration } from "../setup/nativeMcpConfig.js";
import type { ActionClass } from "../types.js";
import { jsonForTerminal, MCP_ADD_DEFAULT_CLASS, shownServerText } from "./mcpAddReview.js";
import { registerMcpDailyCommands } from "./mcpDailyCli.js";
import { recordNativeMcpPinAudit } from "./nativeMcpAudit.js";
import { nativeMcpAllowsUnchangedSubset, nativeMcpPinLabel, nativeMcpPinState } from "./nativeMcpReviewPin.js";
import { reviewAndAllowMcpServer } from "./mcpAddReviewCli.js";
import { mcpConfigForEveryFolder } from "./mcpReviewSteps.js";
import { writeFileAtomic } from "../utils/fs.js";
import { sha256Hex } from "../utils/hash.js";
import {
  listScopedMcpConfigs, MCP_SCOPES, McpScopeError, removeScopedMcpConfig, resolveScopedMcpSelection, scopedMcpDirs, scopedMcpId, writeScopedMcpConfig, type McpScope, type ScopedMcpConfig
} from "./mcpScopes.js";

/**
 * `amc mcp add | remove | list | get | sign` (SH-EXT-02). At a terminal, or with `--yes`, `add` is one confirmed step
 * (mcpAddReview.ts): it starts the server, shows its tools, and only on a yes writes the reviewed file, adds the tools to the
 * signed allowlist and signs a project file. Without a terminal and without `--yes` it writes an UNREVIEWED file as
 * before; mounting it then needs the catalog reviewed (`amc agent-loop mcp-catalog --config <path>`),
 * `expectedCatalogDigest` and `grants` at the top level of the file, the generated tool names and `tool_search` in the
 * signed allowlist, and for the project scope `amc mcp sign`.
 */

const collect = (value: string, previous: string[] = []) => [...previous, value];
export function fail(error: unknown, json: boolean): void {
  const code = error instanceof McpScopeError ? error.code : error instanceof NativeMcpConfigError ? error.code : "mcp-scope-failed";
  const message = error instanceof Error ? error.message : "The MCP scope operation failed.";
  if (json) console.log(JSON.stringify({ ok: false, code, message }, null, 2)); else console.error(message);
  process.exitCode = 1;
}
function scopeOf(value: string | undefined): McpScope {
  if (value === undefined || !MCP_SCOPES.includes(value as McpScope)) throw new McpScopeError("--scope must be user or project.");
  return value as McpScope;
}
/** The yes of this folder in words, with the next step. */
function hereWords({ here, id }: { readonly here: ScopedMcpConfig["here"]; readonly id: string }): string {
  return here === "allowed" ? "allowed in this folder" : `${here === "not-yet" ? "not allowed in this folder yet" : "changed since your yes"}: amc mcp review ${id}`;
}
const dirsFor = (opts: { credentialsHome?: string }) => scopedMcpDirs(process.cwd(), opts.credentialsHome);

export function registerMcpScopeCommands(mcp: Command): void {
  registerMcpDailyCommands(mcp);
  mcp.command("add <id> [command...]")
    .description("Add an MCP server to the user or project scope: at a terminal it shows the server's tools and allows them after you type yes; otherwise it writes an unreviewed file")
    .requiredOption("--scope <scope>", "user (<AMC home>/mcp) or project (.amc/mcp)")
    .option("--transport <kind>", "stdio (default; give the command after --) or streamable-http (give --url and --origin)")
    .option("--url <url>", "streamable-http endpoint").option("--origin <origin>", "streamable-http origin the endpoint must stay on")
    .option("--env-ref <NAME=credentialRef>", "stdio: child variable resolved from an AMC credential reference; repeatable", collect)
    .option("--header-ref <Name=credentialRef>", "streamable-http: header resolved from an AMC credential reference; repeatable", collect)
    .option("--timeout-ms <n>", "per-request timeout")
    .option("--credentials-home <dir>", "AMC home for the user scope").option("--force", "replace an existing file or create a cross-scope collision")
    .option("--action-class <class>", `how AMC treats every allowed tool (default ${MCP_ADD_DEFAULT_CLASS}: each call asks for approval); READ_ONLY only for a server you know only reads`)
    .option("--tool <name>", "allow only this tool of the server; repeatable (default: all of its tools)", collect)
    .option("--allow-unpinned", "acknowledge that a runner can fetch or select executable code AMC cannot pin")
    .option("--allow-unchanged-subset", "after catalog drift, offer only the unchanged granted tools (recorded in the signed review)")
    .option("--yes", "allow the tools without the question (the review is still printed); without a terminal and without --yes the file is written unreviewed")
    .option("--json", "machine-readable output")
    .action(async (id: string, command: string[], opts: { scope?: string; transport?: string; url?: string; origin?: string; envRef?: string[]; headerRef?: string[];
      timeoutMs?: string; credentialsHome?: string; force?: boolean; actionClass?: string; tool?: string[]; yes?: boolean; json?: boolean; allowUnpinned?: boolean; allowUnchangedSubset?: boolean }) => {
      try {
        // The id becomes the server's name in the signed tool policy, which takes only lowercase ids.
        if (!/^[a-z0-9][a-z0-9_-]{0,31}$/.test(id)) throw new McpScopeError(`${JSON.stringify(id)} cannot be a server id: use a lowercase id (1 to 32 lowercase letters, digits, _ or -, starting with a letter or digit).`);
        const refs = (pairs: string[] | undefined) => pairs === undefined ? {} : Object.fromEntries(pairs.map(pair => {
          const at = pair.indexOf("="); if (at <= 0) throw new McpScopeError(`${pair}: expected NAME=credentialRef.`); return [pair.slice(0, at), pair.slice(at + 1)];
        }));
        const timeout = opts.timeoutMs === undefined ? {} : { timeoutMs: Number(opts.timeoutMs) };
        let server: NativeMcpConfiguration["server"];
        if (opts.transport === "streamable-http") {
          if (opts.url === undefined || opts.origin === undefined) throw new McpScopeError("streamable-http needs --url and --origin.");
          if (command.length > 0 || opts.envRef !== undefined) throw new McpScopeError("streamable-http takes no command or --env-ref.");
          server = { transport: "streamable-http", id, url: opts.url, origin: opts.origin, ...(opts.headerRef === undefined ? {} : { headerRefs: refs(opts.headerRef) }), ...timeout };
        } else {
          if (opts.transport !== undefined && opts.transport !== "stdio") throw new McpScopeError("--transport must be stdio or streamable-http (legacy SSE is not supported).");
          if (command.length === 0) throw new McpScopeError("stdio needs the server command after --, for example: amc mcp add fixture --scope project -- node server.mjs");
          if (opts.url !== undefined || opts.origin !== undefined || opts.headerRef !== undefined) throw new McpScopeError("stdio takes no --url, --origin or --header-ref.");
          server = { id, command: command[0]!, ...(command.length > 1 ? { args: command.slice(1) } : {}), ...(opts.envRef === undefined ? {} : { envRefs: refs(opts.envRef) }), ...timeout };
        }
        const actionClass = opts.actionClass ?? MCP_ADD_DEFAULT_CLASS;
        if (!isActionClass(actionClass)) throw new McpScopeError(`--action-class ${JSON.stringify(actionClass)} is not an action class (READ_ONLY, WRITE_LOW, WRITE_HIGH, ...).`);
        const scope = scopeOf(opts.scope), typed: NativeMcpConfiguration = { schemaVersion: 1, server };
        const config = scope === "user" ? mcpConfigForEveryFolder(typed, process.cwd()) : typed;
        const review = opts.yes === true || (process.stdin.isTTY === true && opts.json !== true);
        if (opts.allowUnchangedSubset && !review) throw new McpScopeError("--allow-unchanged-subset requires a terminal review or --yes.");
        if (server.transport !== "streamable-http") {
          console.error(`Local MCP server ${scope}:${id} runs unconfined during discovery and use. It can access files outside the workspace and use the network with your account's permissions.`);
        }
        // When it reviews, nothing is written until the person says yes, so an existing reviewed server keeps working.
        const written = writeScopedMcpConfig(dirsFor(opts), scope, config, opts.force === true, review);
        if (review) {
          await reviewAndAllowMcpServer({ workspace: process.cwd(), dirs: dirsFor(opts), scope, config, path: written.path, actionClass: actionClass as ActionClass,
            only: opts.tool, yes: opts.yes === true, json: opts.json === true, allowUnpinned: opts.allowUnpinned === true, allowUnchangedSubset: opts.allowUnchangedSubset === true, ...(opts.credentialsHome === undefined ? {} : { credentialsHome: opts.credentialsHome }) });
          return;
        }
        const next = [`Review and allow its tools in one step: run this command again at a terminal with --force; or read its tools first with amc agent-loop mcp-catalog --config ${written.path}, then run this command again with --force --yes.`,
          `Or by hand: amc agent-loop mcp-catalog --config ${written.path}; then put "expectedCatalogDigest" and "grants" at the top level of the file (next to "server", not inside it); add each generated tool name and tool_search (READ_ONLY) to .amc/tools.yaml and run amc tools sign.`,
          ...(scope === "project" ? [`Sign it: amc mcp sign ${id} --scope project --expect-digest <sha256 from amc mcp list>`] : []), `Use it: amc agent-loop chat --mcp ${id} --tools workspace --approve-tools <the action class of its grants>`];
        if (opts.json) console.log(JSON.stringify({ ok: true, id, scope, ...written, reviewed: false, next }, null, 2));
        else console.log([`Wrote ${written.path} (sha256 ${written.sha256}); not yet reviewed.`, ...next.map(line => `- ${line}`)].join("\n"));
      } catch (error) { fail(error, opts.json === true); }
    });
  mcp.command("remove <id>")
    .description("Delete a scoped MCP server config and its signature")
    .requiredOption("--scope <scope>", "user or project").option("--credentials-home <dir>", "AMC home for the user scope").option("--json", "machine-readable output")
    .action((id: string, opts: { scope?: string; credentialsHome?: string; json?: boolean }) => {
      try {
        const path = removeScopedMcpConfig(dirsFor(opts), scopeOf(opts.scope), id);
        if (opts.json) console.log(JSON.stringify({ ok: true, id, scope: opts.scope, path }, null, 2)); else console.log(`Removed ${path}.`);
      } catch (error) { fail(error, opts.json === true); }
    });
  mcp.command("list")
    .description("List your MCP servers and whether this folder allows them, with scope, path, digest and signature; never secrets")
    .option("--credentials-home <dir>", "AMC home for the user scope").option("--json", "machine-readable output")
    .action((opts: { credentialsHome?: string; json?: boolean }) => {
      try {
        const dirs = dirsFor(opts);
        const listed = listScopedMcpConfigs(process.cwd(), dirs);
        const servers = listed.entries.map(entry => {
          const validReview = entry.signatureValid !== false && entry.reviewBindingValid !== false && entry.rollbackStatus !== "refused";
          const pinState = validReview ? nativeMcpPinState(entry.config) : "unreviewed";
          return { id: entry.id, scope: entry.scope, here: entry.here, path: entry.path, sha256: entry.sha256, transport: entry.transport, reviewed: entry.reviewed,
            signatureValid: entry.signatureValid, reviewBindingValid: entry.reviewBindingValid, rollbackStatus: entry.rollbackStatus, reviewGeneration: entry.config.reviewGeneration ?? null,
            pinState, pinLabel: nativeMcpPinLabel(pinState), allowUnchangedSubset: validReview && nativeMcpAllowsUnchangedSubset(entry.config.pin),
            auth: entry.transport === "streamable-http" && "auth" in entry.config.server && entry.config.server.auth !== undefined
              ? { kind: entry.config.server.auth.kind, scopes: entry.config.server.auth.scopes ?? [] } : null,
            mountable: entry.here === "allowed" };
        });
        const ambiguous = [...new Set(servers.map(server => server.id))].filter(id => servers.filter(server => server.id === id).length > 1);
        if (opts.json) { console.log(jsonForTerminal({ ok: listed.problems.length === 0, dirs, servers, ambiguous, problems: listed.problems })); }
        else {
          console.log(`user scope: ${shownServerText(dirs.user, 4096)}\nproject scope: ${shownServerText(dirs.project, 4096)}`);
          for (const server of servers) {
            const signature = server.signatureValid === null ? "" : server.signatureValid ? " signed" : server.reviewed ? " signature refused" : " unsigned";
            const rollback = server.rollbackStatus === "not-checkable" ? " · rollback not checkable here"
              : server.rollbackStatus === "refused" ? " · rollback refused (this machine recorded a newer review of this server; review it again)" : "";
            console.log(`${server.id} · ${server.scope === "user" ? "only for you" : "for this folder"} · ${hereWords(server)}`);
            console.log(`  ${server.scope}:${server.id} ${server.transport} ${server.pinLabel}${signature}${rollback}`
              + `${server.reviewBindingValid === false ? " · signed grant does not match config" : ""}`
              + `${server.allowUnchangedSubset ? " · unchanged subset allowed after catalog drift" : ""} ${shownServerText(server.path, 4096)} sha256=${server.sha256}`);
          }
          for (const id of ambiguous) console.log(`${id} exists in both scopes: --mcp must say project:${id} or user:${id}`);
          for (const problem of listed.problems) console.error(`${problem.scope}: ${shownServerText(problem.path, 4096)}: ${shownServerText(problem.reason, 4096)}`);
          if (servers.length === 0) console.log(listed.problems.length === 0 ? "No scoped MCP servers." : "No usable MCP servers: each file above could not be read, for the reason after its path.");
        }
        if (listed.problems.length > 0) process.exitCode = 1;
      } catch (error) { fail(error, opts.json === true); }
    });
  mcp.command("get <selection>")
    .description("Show one scoped config (id, project:id or user:id) as --mcp would admit it")
    .option("--credentials-home <dir>", "AMC home for the user scope").option("--json", "machine-readable output")
    .action((selection: string, opts: { credentialsHome?: string; json?: boolean }) => {
      try {
        const [entry] = resolveScopedMcpSelection(process.cwd(), [selection], dirsFor(opts)).entries;
        if (opts.json) console.log(JSON.stringify({ ok: true, ...entry }, null, 2));
        else console.log(`${entry!.scope}:${entry!.id} ${entry!.path} sha256=${entry!.sha256} ${entry!.reviewed ? "reviewed" : "unreviewed"}\n${jsonForTerminal(entry!.config)}`);
      } catch (error) { fail(error, opts.json === true); }
    });
  mcp.command("sign <id>")
    .description("Sign a project config or a pinned user config over its exact bytes with the workspace BUNDLE signing policy (writes the signature beside it); the bytes must have the digest you reviewed")
    .requiredOption("--scope <scope>", "project or user (a user review needs a pin to be signed)")
    .requiredOption("--expect-digest <sha256>", "the file digest shown by amc mcp list, reviewed by you; nothing is signed when the file differs")
    .option("--json", "machine-readable output")
    .action(async (id: string, opts: { scope?: string; expectDigest: string; json?: boolean }) => {
      try {
        const scope = scopeOf(opts.scope), path = `${dirsFor({})[scope]}/${scopedMcpId(id)}.json`;
        if (scope === "user" && !existsSync(path)) throw new McpScopeError("Only the project scope is signed without a user review pin.");
        const loaded = loadNativeMcpConfiguration(path, undefined, { noFollow: true });
        const bytes = nativeMcpConfigurationBytes(loaded)!;
        if (scope === "user" && !loaded.config.pin) throw new McpScopeError("Only the project scope is signed without a user review pin.");
        if (sha256Hex(bytes) !== opts.expectDigest) throw new McpScopeError(`${path} has sha256 ${loaded.sha256}, not the --expect-digest you reviewed; nothing was signed.`, "mcp-scope-digest-mismatch");
        const prepared = await prepareFileSignatureWithAuditor(process.cwd(), path, bytes, "BUNDLE");
        prepared.assertCurrent();
        const signaturePath = mcpSignaturePath(process.cwd(), path);
        writeFileAtomic(signaturePath, prepared.signatureBytes, 0o600);
        const [entry] = resolveScopedMcpSelection(process.cwd(), [`${scope}:${id}`], dirsFor({})).entries;
        if (scope === "project" && loaded.config.reviewGeneration !== undefined) recordProjectMcpReview(process.cwd(), loaded);
        recordAcceptedMcpBinding(process.cwd(), loaded);
        const evidenceSession = loaded.config.pin ? recordNativeMcpPinAudit(process.cwd(), {
          serverId: id, configDigest: prepared.digestSha256, status: "created", pinLabel: nativeMcpPinLabel(nativeMcpPinState(loaded.config)),
        }) : null;
        if (opts.json) console.log(jsonForTerminal({ ok: true, id, path, sha256: prepared.digestSha256, signaturePath, reviewed: entry!.reviewed,
          ...(evidenceSession ? { evidenceSession } : {}) }));
        else console.log(`Signed ${path} (sha256 ${prepared.digestSha256}) into ${signaturePath}${entry!.reviewed ? "" : "; the file is still unreviewed (no expectedCatalogDigest or grants)"}.${evidenceSession ? ` Evidence session ${evidenceSession}.` : ""}`);
      } catch (error) { fail(error, opts.json === true); }
    });
}
