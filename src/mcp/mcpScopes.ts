import { chmodSync, closeSync, constants, existsSync, fstatSync, lstatSync, mkdirSync, openSync, readdirSync, renameSync, rmSync, unlinkSync } from "node:fs";
import { admitFolderContent, FOLDER_NOT_TRUSTED_WORDS } from "../security/workspaceTrust.js";
import { randomBytes } from "node:crypto";
import { basename, dirname, join, resolve } from "node:path";
import { resolveAmcHome } from "../credentials/credentialsPaths.js";
import { loadNativeMcpConfiguration, MCP_ROLLBACK_WORDS, mcpBindingRollbackStatus, mcpNotYetAllowedHere, mcpNotYetWords, mcpReviewRefusalMessage, nativeMcpConfigSignatureStatus,
  nativeMcpGrantBindingStatus, NativeMcpConfigError, projectMcpRollbackStatus, type LoadedNativeMcpConfiguration, type NativeMcpConfiguration } from "../setup/nativeMcpConfig.js";
import { loadVerifiedToolsConfigSnapshot, type VerifiedToolsConfigSnapshot } from "../toolhub/toolhubValidators.js";
import { mcpKeptOff, mcpKeptOffAt } from "./mcpUse.js";
import { sha256Hex } from "../utils/hash.js";
import { writeFileAtomic } from "../utils/fs.js";

/**
 * MCP config scopes (SH-EXT-02): one reviewed `NativeMcpConfiguration` file per server, in the user scope
 * (`<AMC home>/mcp/<id>.json`, the same home the OAuth token store and `AMC_HOME` use) or the project scope
 * (`<workspace>/.amc/mcp/<id>.json`). `--mcp <id>` resolves an id to the file and its sha256 pin and hands both to
 * the unchanged `--mcp-config` review, so a scoped mount needs exactly what an explicit one needs: a reviewed
 * catalog digest, grants, and the signed tool allowlist.
 *
 * NO MERGE, NO SILENT SHADOWING. Claude Code lets a project `.mcp.json` shadow the user's server of the same id; a
 * cloned repository could then substitute a server whose generated tool names still match the operator's signed
 * grants. Here an id present in both scopes is refused until the operator writes `project:<id>` or `user:<id>`. A
 * project file must carry a valid `<file>.sig` BUNDLE signature; a user file must be the operator's own private
 * file. `${VAR}` expansion is not offered: AMC's `envRefs`/`headerRefs` credential references already keep values
 * out of the file.
 */

export type McpScope = "user" | "project";
export const MCP_SCOPES: readonly McpScope[] = Object.freeze(["user", "project"]);
const MCP_SCOPED_ID = /^[a-zA-Z0-9_-]{1,32}$/;
/** A server id as every scope command must check it BEFORE building a path from it. */
export function scopedMcpId(id: string): string {
  if (!MCP_SCOPED_ID.test(id)) throw new McpScopeError("A server id is 1 to 32 letters, digits, _ or -.");
  return id;
}

export interface McpScopeDirs { readonly user: string; readonly project: string }
export function scopedMcpDirs(workspace: string, credentialsHome?: string): McpScopeDirs {
  return { user: join(resolveAmcHome(credentialsHome === undefined ? {} : { homeDir: credentialsHome }), "mcp"), project: join(resolve(workspace), ".amc", "mcp") };
}

export class McpScopeError extends Error {
  constructor(message: string, readonly code = "mcp-scope-invalid") { super(message); this.name = "McpScopeError"; }
}
const refuse = (message: string, code?: string): never => { throw new McpScopeError(message, code); };

export interface ScopedMcpConfig {
  readonly id: string;
  readonly scope: McpScope;
  readonly path: string;
  readonly sha256: string;
  readonly transport: "stdio" | "streamable-http";
  /** Catalog digest and grants present: the file can be mounted once the allowlist names its tools. */
  readonly reviewed: boolean;
  /** Whether the sidecar verifies, or null for a previously unsigned user config. */
  readonly signatureValid: boolean | null;
  readonly reviewBindingValid: boolean | null;
  readonly rollbackStatus: ReturnType<typeof projectMcpRollbackStatus> | null;
  /** The yes of this folder: there, not given yet, or given to something else than what stands in the file now. */
  readonly here: "allowed" | "not-yet" | "changed";
  readonly config: NativeMcpConfiguration;
}
export interface ScopedMcpProblem { readonly scope: McpScope; readonly path: string; readonly reason: string }
interface McpScopeReadOptions { readonly noFollow?: boolean; /** To show or sign it, not to start it: also one that is off in all folders. */ readonly toStart?: false }

/** Owner-only regular file in a directory nobody else can write; the check is on the opened descriptor. */
export function assertPrivateFile(path: string, uid: number | undefined = typeof process.getuid === "function" ? process.getuid() : undefined): void {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile()) refuse(`${path} is not a regular file`);
    if (uid === undefined) return; // Windows: no POSIX owner or mode bits to check
    if (stat.uid !== uid) refuse(`${path} is not owned by the current user`);
    if ((stat.mode & 0o022) !== 0) refuse(`${path} is group- or world-writable`);
    const parent = lstatSync(dirname(path));
    if (parent.uid !== uid || (parent.mode & 0o022) !== 0) refuse(`${dirname(path)} is not a private directory owned by the current user`);
  } finally { closeSync(fd); }
}

/**
 * The project signature is verified over the bytes `loaded` was parsed and pinned from, never a second read of the
 * path: a file swapped between the two reads would otherwise get a valid verdict for bytes other than the ones that mount.
 */
export function scopedProjectSignatureValid(workspace: string, loaded: LoadedNativeMcpConfiguration, _options?: McpScopeReadOptions): boolean {
  return nativeMcpConfigSignatureStatus(workspace, loaded) === true;
}

function scopedRollbackStatus(workspace: string, scope: McpScope, loaded: LoadedNativeMcpConfiguration, binding: boolean | null): ScopedMcpConfig["rollbackStatus"] {
  const bound = mcpBindingRollbackStatus(loaded, binding);
  if (bound === "refused") return "refused";
  if (scope === "project") return projectMcpRollbackStatus(workspace, loaded);
  return binding === true ? bound ?? "not-checkable" : null;
}

function describe(workspace: string, scope: McpScope, path: string, snapshot: VerifiedToolsConfigSnapshot, uid?: number, options?: McpScopeReadOptions): ScopedMcpConfig {
  if (scope === "user") assertPrivateFile(path, uid);
  const loaded = loadNativeMcpConfiguration(path, undefined, { noFollow: options?.noFollow ?? true });
  const id = basename(path, ".json");
  if (loaded.config.server.id !== id) refuse(`${path} declares server id ${JSON.stringify(loaded.config.server.id)}; a scoped file must be named exactly <id>.json`);
  const reviewBindingValid = nativeMcpGrantBindingStatus(loaded, snapshot);
  const signature = nativeMcpConfigSignatureStatus(workspace, loaded);
  const signatureRequired = scope === "project" || loaded.config.pin !== undefined || reviewBindingValid === true;
  const reviewed = typeof loaded.config.expectedCatalogDigest === "string" && (loaded.config.grants?.length ?? 0) > 0;
  const signatureValid = signatureRequired ? signature === true : signature, notYet = mcpNotYetAllowedHere(loaded, snapshot, signature);
  const rollbackStatus = notYet && scope === "user" ? null : scopedRollbackStatus(workspace, scope, loaded, reviewBindingValid);
  const changed = signatureValid === false || reviewBindingValid === false || rollbackStatus === "refused";
  return { id, scope, path, sha256: loaded.sha256, transport: loaded.config.server.transport ?? "stdio", reviewed, signatureValid,
    reviewBindingValid, rollbackStatus, here: notYet ? "not-yet" : changed ? "changed" : reviewed ? "allowed" : "not-yet", config: loaded.config };
}

/** Every `<id>.json` in both scopes; a file that cannot be admitted is a problem, never a silent omission. */
export function listScopedMcpConfigs(workspace: string, dirs: McpScopeDirs, uid?: number): { readonly entries: readonly ScopedMcpConfig[]; readonly problems: readonly ScopedMcpProblem[] } {
  const entries: ScopedMcpConfig[] = [], problems: ScopedMcpProblem[] = [];
  let snapshot: VerifiedToolsConfigSnapshot | undefined;
  for (const scope of MCP_SCOPES) {
    let names: string[];
    try { names = readdirSync(dirs[scope]).filter(name => name.endsWith(".json")).sort(); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") continue; problems.push({ scope, path: dirs[scope], reason: "scope directory could not be listed" }); continue; }
    for (const name of names) {
      const path = join(dirs[scope], name);
      if (!MCP_SCOPED_ID.test(basename(name, ".json"))) { problems.push({ scope, path, reason: "file name is not a valid server id" }); continue; }
      try { entries.push(describe(workspace, scope, path, snapshot ??= loadVerifiedToolsConfigSnapshot(workspace, undefined, { contained: true }), uid)); }
      catch (error) { problems.push({ scope, path, reason: error instanceof McpScopeError || error instanceof NativeMcpConfigError ? error.message : "config could not be read" }); }
    }
  }
  return { entries, problems };
}

/** `id`, `project:id` or `user:id`. */
function parseSelection(item: string): { readonly id: string; readonly scope: McpScope | null } {
  const at = item.indexOf(":");
  const scope = at === -1 ? null : item.slice(0, at), id = at === -1 ? item : item.slice(at + 1);
  if (scope !== null && !MCP_SCOPES.includes(scope as McpScope)) return refuse(`--mcp ${JSON.stringify(item)}: the scope must be project or user.`);
  if (!MCP_SCOPED_ID.test(id)) return refuse(`--mcp ${JSON.stringify(item)}: a server id is 1 to 32 letters, digits, _ or -.`);
  return { id, scope: scope as McpScope | null };
}

/** The one saved server that `id`, `project:id` or `user:id` names, whatever its state. A project file only from a folder this computer trusts. */
export function findScopedMcp(workspace: string, item: string, dirs: McpScopeDirs, snapshot?: VerifiedToolsConfigSnapshot, uid?: number, options?: McpScopeReadOptions): ScopedMcpConfig {
  const { id, scope } = parseSelection(item);
  const present = MCP_SCOPES.filter(candidate => existsSync(join(dirs[candidate], `${id}.json`)));
  if (present.length === 0) return refuse(`--mcp ${id}: no ${dirs.project}/${id}.json or ${dirs.user}/${id}.json; add one with amc mcp add.`, "mcp-scope-missing");
  if (scope === null && present.length > 1) return refuse(`--mcp ${id} exists in both scopes (${dirs.project}/${id}.json and ${dirs.user}/${id}.json); select project:${id} or user:${id} explicitly.`, "mcp-scope-ambiguous");
  const chosen = scope ?? present[0]!;
  if (!present.includes(chosen)) return refuse(`--mcp ${item}: no ${dirs[chosen]}/${id}.json.`, "mcp-scope-missing");
  // HP-19: a project server is the folder's own file; it is used only from a folder this machine trusts.
  if (chosen === "project" && !admitFolderContent(workspace).loaded) return refuse(`--mcp ${id}: ${FOLDER_NOT_TRUSTED_WORDS}`, "mcp-scope-untrusted-folder");
  return describe(workspace, chosen, join(dirs[chosen], `${id}.json`), snapshot ?? loadVerifiedToolsConfigSnapshot(workspace, undefined, { contained: true }), uid, options);
}

/**
 * The person keeps this server off (mcpUse.ts), so AMC does not start it for a chat, a run or a session of an editor. The
 * message is the sentence of the list for a terminal, and no path of this computer stands in it.
 */
export class McpKeptOff extends McpScopeError {}
/** Refuses such a start when the list keeps the server off. */
export function refuseKeptOff(kept: ReturnType<typeof mcpKeptOff>): void {
  if (kept !== null) throw new McpKeptOff(kept.words, kept.code);
}

/**
 * Resolve `--mcp` ids to admitted files and their exact-bytes pins. A server that is named to start is asked about by its
 * name first ({@link refuseKeptOff}); `toStart: false` only shows or signs it. The list is the one of the home of `dirs.user`.
 */
export function resolveScopedMcpSelection(workspace: string, selection: readonly string[], dirs: McpScopeDirs, uid?: number,
  options?: McpScopeReadOptions): { readonly paths: string[]; readonly pins: string[]; readonly entries: ScopedMcpConfig[] } {
  const paths: string[] = [], pins: string[] = [], entries: ScopedMcpConfig[] = [];
  const snapshot = selection.length === 0 ? undefined : loadVerifiedToolsConfigSnapshot(workspace, undefined, { contained: true });
  for (const item of selection) {
    const entry = findScopedMcp(workspace, item, dirs, snapshot, uid, options), { id } = entry;
    if (options?.toStart !== false) refuseKeptOff(mcpKeptOff(`${entry.scope}:${id}`, dirname(dirs.user)));
    if (entry.scope === "project" && entry.signatureValid !== true) return refuse(`${entry.path} needs a valid BUNDLE signature in ${entry.path}.sig; review it, then run amc mcp sign ${id} --scope project --expect-digest ${entry.sha256}.`, "mcp-scope-unsigned");
    const message = (reason: Parameters<typeof mcpReviewRefusalMessage>[3], text: string) =>
      mcpReviewRefusalMessage(workspace, entry.id, entry.sha256, reason, text);
    if (entry.reviewBindingValid === false) return refuse(message("config-binding-mismatch",
      "The signed MCP grants do not match this configuration or could not be verified. Review the server again."), "mcp-scope-tampered");
    if (entry.signatureValid === false && entry.here === "not-yet") return refuse(mcpNotYetWords(id), "mcp-scope-unsigned");
    if (entry.signatureValid === false) return refuse(message("config-signature-invalid",
      "This MCP review needs a valid BUNDLE signature from this workspace. Review again with amc mcp add --force."), "mcp-scope-unsigned");
    if (entry.rollbackStatus === "refused") return refuse(message("config-rollback-refused", MCP_ROLLBACK_WORDS), "mcp-scope-tampered");
    paths.push(entry.path); pins.push(entry.sha256); entries.push(entry);
  }
  return { paths, pins, entries };
}

/**
 * Glue for run, chat and ACP: append the resolved scoped files to the explicit `--mcp-config` list, pinning every
 * explicit path to its current bytes so the two lists stay paired. `amc agent-loop run`, `amc chat`, each question of that
 * chat and `amc acp` begin here. So settings that are named by their place, for their tools (`--mcp-config`) or for a
 * prepared request (`--mcp-prompt-config`), are asked about here, as a server that is named by its name is. Each of them is
 * asked about once more right before it starts (mountChosenServers.ts, {@link refuseKeptOffRequest}).
 */
export function mergeScopedMcpSelection<T extends { readonly mcp?: readonly string[]; readonly mcpConfig?: string | readonly string[];
  readonly mcpConfigSha256?: string | readonly string[]; readonly mcpPromptConfig?: string; readonly credentialsHome?: string }>(options: T, workspace: string): T {
  const explicit = options.mcpConfig === undefined ? [] : typeof options.mcpConfig === "string" ? [options.mcpConfig] : [...options.mcpConfig];
  for (const path of options.mcpPromptConfig === undefined ? explicit : [...explicit, options.mcpPromptConfig]) refuseKeptOff(mcpKeptOffAt(path, options.credentialsHome));
  if (options.mcp === undefined || options.mcp.length === 0) return options;
  const explicitPins = options.mcpConfigSha256 === undefined ? explicit.map(path => loadNativeMcpConfiguration(path).sha256)
    : typeof options.mcpConfigSha256 === "string" ? [options.mcpConfigSha256] : [...options.mcpConfigSha256];
  const resolved = resolveScopedMcpSelection(workspace, options.mcp, scopedMcpDirs(workspace, options.credentialsHome));
  return { ...options, mcpConfig: [...explicit, ...resolved.paths], mcpConfigSha256: [...explicitPins, ...resolved.pins] };
}

/** The same question for the prepared request of a run (`--mcp-prompt mcp:<id>/<name>`), right before its server starts for it. */
export function refuseKeptOffRequest(options: { readonly mcpPrompt?: string; readonly mcpPromptConfig?: string; readonly credentialsHome?: string }, workspace: string): void {
  const { mcpPrompt = "", mcpPromptConfig, credentialsHome } = options, id = mcpPrompt.slice("mcp:".length, mcpPrompt.indexOf("/"));
  refuseKeptOff(mcpKeptOffAt(mcpPromptConfig ?? findScopedMcp(workspace, id, scopedMcpDirs(workspace, credentialsHome)).path, credentialsHome));
}

/**
 * `amc mcp add`: write a new unreviewed file; never overwrite, never shadow the other scope, without `--force`. The
 * file is VALIDATED BEFORE IT LANDS: it is written to a temporary name, admitted exactly as an explicit `--mcp-config`
 * would be, and only then renamed over `<id>.json` (and the stale `.sig` removed), so a rejected add leaves nothing
 * behind and a `--force` add never replaces a valid file with an invalid one. The user-scope directory is created
 * owner-only and an existing one is tightened, because `assertPrivateFile` refuses a group-writable parent.
 */
/** The text of a saved file, so its digest is known before it is written. */
export const scopedMcpText = (config: NativeMcpConfiguration): string => `${JSON.stringify(config, null, 2)}\n`;

/** Writes the file; with `checkOnly` it runs every check (id, existing file, other scope, schema) and writes nothing. */
export function writeScopedMcpConfig(dirs: McpScopeDirs, scope: McpScope, config: NativeMcpConfiguration, force = false,
  checkOnly = false): { readonly path: string; readonly sha256: string } {
  const id = scopedMcpId(config.server.id);
  const path = join(dirs[scope], `${id}.json`), other = scope === "project" ? "user" : "project";
  if (!force && existsSync(path)) return refuse(`${path} exists; pass --force to replace it (its signature, if any, no longer applies).`);
  if (!force && existsSync(join(dirs[other], `${id}.json`))) return refuse(`${id} already exists in the ${other} scope (${join(dirs[other], `${id}.json`)}); use another id, or --force to create a collision that --mcp must then qualify.`);
  mkdirSync(dirs[scope], { recursive: true, mode: 0o700 });
  if (scope === "user") chmodSync(dirs[scope], 0o700); // a directory that already existed (an earlier add under umask 002 made it 0775) is tightened too
  const bytes = scopedMcpText(config);
  const pending = join(dirs[scope], `.${id}.${randomBytes(6).toString("hex")}.pending`);
  writeFileAtomic(pending, bytes, 0o600);
  try { loadNativeMcpConfiguration(pending); }
  catch (error) { try { unlinkSync(pending); } catch { /* already gone */ } throw error; }
  const written = { path, sha256: sha256Hex(Buffer.from(bytes)) };
  if (checkOnly || holds(path, written.sha256)) { unlinkSync(pending); return written; } // The same bytes keep every yes they have.
  renameSync(pending, path);
  removeSignatures(path);
  return written;
}

function holds(path: string, sha256: string): boolean {
  try { return loadNativeMcpConfiguration(path, undefined, { noFollow: true }).sha256 === sha256; } catch { return false; }
}
/** Other bytes, or none, need a new yes in every folder. */
function removeSignatures(path: string): void {
  const own = new RegExp(`^${basename(path).replaceAll(".", "\\.")}(?:\\.[a-f0-9]{16})?\\.sig$`);
  for (const name of readdirSync(dirname(path))) if (own.test(name)) unlinkSync(join(dirname(path), name));
}

/** Where the words of the last yes stand, beside the settings (mcpWords.ts). */
export const mcpWordsPath = (settings: string): string => settings.replace(/\.json$/, ".words");
export function removeScopedMcpConfig(dirs: McpScopeDirs, scope: McpScope, id: string): string {
  const path = join(dirs[scope], `${scopedMcpId(id)}.json`);
  if (!existsSync(path)) return refuse(`${path} does not exist.`, "mcp-scope-missing");
  unlinkSync(path);
  rmSync(mcpWordsPath(path), { force: true });
  removeSignatures(path);
  return path;
}
