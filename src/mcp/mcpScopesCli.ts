import { existsSync } from "node:fs";
import { join } from "node:path";
import type { Command } from "commander";
import { resolveAmcHome } from "../credentials/credentialsPaths.js";
import { prepareFileSignatureWithAuditor } from "../org/orgSigner.js";
import { loadNativeMcpConfiguration, mcpSignaturePath, NativeMcpConfigError, nativeMcpConfigurationBytes, recordAcceptedMcpBinding, recordProjectMcpReview } from "../setup/nativeMcpConfig.js";
import { registerMcpAddCommand } from "./mcpAddCli.js";
import { jsonForTerminal, shownServerText } from "./mcpAddReview.js";
import { MCP_OFF_FORGOTTEN, MCP_USE_UNREADABLE, mcpInUse, mcpKeptOff, type McpUseState } from "./mcpUse.js";
import { registerMcpDailyCommands } from "./mcpDailyCli.js";
import { removeMcp } from "./mcpRemove.js";
import { recordNativeMcpPinAudit } from "./nativeMcpAudit.js";
import { nativeMcpAllowsUnchangedSubset, nativeMcpPinLabel, nativeMcpPinState } from "./nativeMcpReviewPin.js";
import { toErrorMessage } from "../utils/errors.js";
import { writeFileAtomic } from "../utils/fs.js";
import { sha256Hex } from "../utils/hash.js";
import {
  listScopedMcpConfigs, MCP_SCOPES, McpScopeError, resolveScopedMcpSelection, scopedMcpDirs, scopedMcpId, type McpScope, type ScopedMcpConfig
} from "./mcpScopes.js";

/** `amc mcp remove | list | get | sign`; `add` is in mcpAddCli.ts, the short commands for a saved server in mcpDailyCli.ts. */
export function fail(error: unknown, json: boolean): void {
  const code = error instanceof McpScopeError ? error.code : error instanceof NativeMcpConfigError ? error.code : "mcp-scope-failed";
  const message = error instanceof Error ? toErrorMessage(error) : "The MCP scope operation failed.";
  if (json) console.log(JSON.stringify({ ok: false, code, message }, null, 2)); else console.error(message);
  process.exitCode = 1;
}
export function scopeOf(value: string | undefined): McpScope {
  if (value === undefined || !MCP_SCOPES.includes(value as McpScope)) throw new McpScopeError("--scope must be user or project.");
  return value as McpScope;
}
/** The yes of this folder in words, with the next step. */
function hereWords({ here, id, use }: { readonly here: ScopedMcpConfig["here"]; readonly id: string; readonly use: McpUseState | "nowhere" | null }): string {
  if (use === "nowhere") return `off in all folders: amc mcp on ${id} --everywhere`;
  const on = { on: " · on", must: " · on, a chat needs it", off: ` · off (amc mcp on ${id})` };
  return here === "allowed" ? `allowed in this folder${use === null ? " · on or off not known" : on[use]}` : `${here === "not-yet" ? "not allowed in this folder yet" : "changed since your yes"}: amc mcp review ${id}`;
}
const dirsFor = (opts: { credentialsHome?: string }) => scopedMcpDirs(process.cwd(), opts.credentialsHome);

export function registerMcpScopeCommands(mcp: Command): void {
  registerMcpDailyCommands(mcp);
  registerMcpAddCommand(mcp);
  mcp.command("remove <id>")
    .description("Remove a saved MCP server with its tools in this folder and its sign-in; its saved keys stay")
    .requiredOption("--scope <scope>", "user or project").option("--credentials-home <dir>", "AMC home for the user scope").option("--json", "machine-readable output")
    .action(async (id: string, opts: { scope?: string; credentialsHome?: string; json?: boolean }) => {
      try {
        const scope = scopeOf(opts.scope), { path, tools, keys, signedOut, recorded } = await removeMcp(process.cwd(), scope, id, opts.credentialsHome);
        if (opts.json) { console.log(JSON.stringify({ ok: true, id, scope, path, tools, keys, signedOut, recorded }, null, 2)); return; }
        console.log(`Removed ${path}.${tools > 0 ? ` ${tools} tool${tools === 1 ? "" : "s"} left the signed list of this folder.` : ""}${signedOut ? " You are signed out of it on this computer." : ""}`);
        if (scope === "user") console.log(`It is gone in your other folders too. A folder where it was on says so at its next chat, until you type there: amc mcp off ${id}`);
        if (keys.length > 0) console.log(`Its saved keys are still there, because something else may use them: ${keys.join(", ")}.`);
        if (!recorded) console.error("AMC could not write that into its record (is the vault unlocked? amc vault unlock).");
      } catch (error) { fail(error, opts.json === true); }
    });
  mcp.command("list")
    .description("List your MCP servers and whether this folder allows them, with scope, path, digest and signature; never secrets")
    .option("--credentials-home <dir>", "AMC home for the user scope").option("--json", "machine-readable output")
    .action((opts: { credentialsHome?: string; json?: boolean }) => {
      try {
        const dirs = dirsFor(opts);
        const listed = listScopedMcpConfigs(process.cwd(), dirs);
        const inUse = mcpInUse(process.cwd(), opts.credentialsHome);
        const servers = listed.entries.map(entry => {
          const validReview = entry.signatureValid !== false && entry.reviewBindingValid !== false && entry.rollbackStatus !== "refused";
          const pinState = validReview ? nativeMcpPinState(entry.config) : "unreviewed", name = `${entry.scope}:${entry.id}`, kept = mcpKeptOff(name, opts.credentialsHome)?.code;
          // Null: AMC cannot read the list, so it says of no server whether it is on.
          return { id: entry.id, scope: entry.scope, here: entry.here, use: inUse === "damaged" || kept === "mcp-use-unreadable" ? null : kept === "mcp-off-everywhere" ? "nowhere" as const : inUse[name] ?? "off" as const, path: entry.path, sha256: entry.sha256, transport: entry.transport, reviewed: entry.reviewed,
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
          if (inUse === "damaged") console.error(MCP_USE_UNREADABLE.replace(" See them: amc mcp list", ` The file is ${shownServerText(join(opts.credentialsHome ?? resolveAmcHome(), "state", "mcp-use", "this-computer.json"), 4096)}. Move it away, then switch them on again. ${MCP_OFF_FORGOTTEN}`));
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
        const [entry] = resolveScopedMcpSelection(process.cwd(), [selection], dirsFor(opts), undefined, { toStart: false }).entries;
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
        const [entry] = resolveScopedMcpSelection(process.cwd(), [`${scope}:${id}`], dirsFor({}), undefined, { toStart: false }).entries;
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
