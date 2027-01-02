import { createHash } from "node:crypto";
import { closeSync, constants, fstatSync, openSync, readSync, realpathSync } from "node:fs";
import { basename, dirname, resolve } from "node:path";
import { credentialRef } from "../credentials/credentialRef.js";
import { CredentialVaultLockedError } from "../credentials/credentialsVault.js";
import { LocalCredentialsService } from "../credentials/localCredentialsService.js";
import { freezeToolArguments } from "../tools/toolArguments.js";
import { verifyAuditorSignatureBytes } from "../org/orgSignatureBytes.js";
import { checkHighWater, readHighWater, recordHighWater, workspaceScope } from "../keys/highWater.js";
import { sha256Hex } from "../utils/hash.js";
import { isActionClass } from "../governor/actionCatalog.js";
import { loadVerifiedToolsConfigSnapshot, type VerifiedToolsConfigSnapshot } from "../toolhub/toolhubValidators.js";
import { selectSupportedNativeTools, type NativeToolCapability } from "../agent/nativeToolCapabilities.js";
import { NATIVE_MCP_MAX_TOTAL_LIMIT_MS, validateNativeMcpToolAliases, discoverNativeMcpCatalog, nativeMcpToolName, type NativeMcpCatalog, type NativeMcpGrant, type NativeMcpServer } from "../mcp/nativeMcpClient.js";
import type { ActionClass } from "../types.js";
import type { ToolApprovalGateOptions } from "../agent/approvalGate.js";
import { NativeMcpHttpRefused, nativeMcpHttpEndpoint, nativeMcpNotificationLifetime, validateNativeMcpHeaderNames } from "../mcp/nativeMcpHttpTransport.js";
import { isNativeMcpProtocolVersion } from "../mcp/protocol/version.js";
import { isEgressRefusal } from "../residency/checkEgress.js";
import { managedExtensionRefusal } from "../managed/managedFloor.js";
import { loadManagedState } from "../managed/managedPolicy.js";
import { folderContentVerdict, projectEnvAdmitted } from "../security/workspaceTrust.js";
import { recordNativeMcpPinAudit } from "../mcp/nativeMcpAudit.js";
import { bindMcpReview, nativeMcpReviewPinSchema, type NativeMcpReviewPin } from "../mcp/nativeMcpReviewPin.js";
import { assertNoDuplicateJsonKeys } from "../utils/json.js";
import { isWithin } from "../utils/pathSafety.js";
import { NativeMcpOAuthRefused, nativeMcpOAuthUrl, nativeMcpScopes } from "../mcp/oauth/discovery.js";
import { NativeMcpOAuthTokenStore } from "../mcp/oauth/tokenStore.js";
import {
  authorizeNativeMcpOAuth, resolveNativeMcpOAuth, withNativeMcpOAuthStepUp,
  type NativeMcpOAuthConfig, type NativeMcpOAuthReceipt
} from "../mcp/oauth/authorize.js";

interface StdioConfiguration {
  readonly transport?: "stdio";
  readonly id: string;
  readonly command: string;
  readonly args?: readonly string[];
  /** Child variable name -> AMC credential reference. Literal env is refused. */
  readonly envRefs?: Readonly<Record<string, string>>;
  readonly timeoutMs?: number;
  /** Upper bound for one tools/call while server progress renews timeoutMs; pinned by the config digest. */
  readonly maxTotalMs?: number;
  /** Are its tools in each question from the start, or searched for? Without it a chat decides by their number. */
  readonly loading?: "always" | "when-needed";
  /** Exact protocol version; without it AMC probes server/discover and falls back to initialize. */
  readonly protocolVersion?: string;
  readonly sampling?: boolean;
}
interface HttpConfiguration {
  readonly transport: "streamable-http";
  readonly id: string;
  readonly url: string;
  readonly origin: string;
  /** Complete header value, such as a Bearer credential, resolved privately. */
  readonly headerRefs?: Readonly<Record<string, string>>;
  readonly timeoutMs?: number;
  readonly maxTotalMs?: number;
  readonly loading?: "always" | "when-needed";
  readonly notificationLifetimeMs?: number;
  readonly protocolVersion?: string;
  readonly sampling?: boolean;
  /** OAuth 2.1 per the MCP 2026-07-28 authorization spec; exclusive with headerRefs. */
  readonly auth?: NativeMcpOAuthConfig;
}

export interface NativeMcpConfiguration {
  readonly schemaVersion: 1 | 2;
  readonly server: StdioConfiguration | HttpConfiguration;
  readonly expectedCatalogDigest?: string;
  readonly grants?: readonly NativeMcpGrant[];
  readonly pin?: NativeMcpReviewPin;
  readonly reviewGeneration?: number;
}
export interface LoadedNativeMcpConfiguration {
  readonly path: string;
  readonly sha256: string;
  readonly config: NativeMcpConfiguration;
}
/** Stable refusal reasons; every message is a fixed string that never echoes config bytes, env values or secrets. */
export type NativeMcpRefusalCode = "mcp-config-invalid" | "mcp-config-tampered" | "mcp-config-unpaired" | "mcp-config-duplicate"
  | "mcp-config-unreviewed" | "mcp-grant-class-mismatch" | "mcp-credential-unavailable" | "mcp-oauth-refused";
export class NativeMcpConfigError extends Error {
  /** `wantsSignIn`: a person can put it right by signing in to the service. */
  constructor(message: string, readonly code: NativeMcpRefusalCode = "mcp-config-invalid", readonly wantsSignIn = false) { super(message); }
}
const refuse = (message: string, code?: NativeMcpRefusalCode): never => { throw new NativeMcpConfigError(message, code); };
function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
function onlyKeys(value: Record<string, unknown>, allowed: readonly string[]): boolean {
  return Object.keys(value).every(key => allowed.includes(key));
}

const loadedConfigurations = new WeakMap<NativeMcpConfiguration, LoadedNativeMcpConfiguration>();
const configurationBytes = new WeakMap<LoadedNativeMcpConfiguration, Buffer>();
/** The exact bytes a loaded configuration was parsed and pinned from, so a signature check never re-reads the path (TOCTOU). */
export function nativeMcpConfigurationBytes(loaded: LoadedNativeMcpConfiguration): Buffer | undefined {
  return configurationBytes.get(loaded);
}
const CONFIGURATION_BYTES = 256 * 1024;

/** A growing file stays bounded; a FIFO cannot block operator-config admission. */
function readNativeMcpConfigurationBytes(path: string, noFollow = false): Buffer {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK | (noFollow ? constants.O_NOFOLLOW : 0));
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size > CONFIGURATION_BYTES) return refuse("MCP config must be a JSON file no larger than 256 KiB.");
    const bytes = Buffer.alloc(CONFIGURATION_BYTES + 1);
    let size = 0;
    while (size < bytes.length) {
      const count = readSync(fd, bytes, size, bytes.length - size, null);
      if (count === 0) break;
      size += count;
    }
    if (size > CONFIGURATION_BYTES) return refuse("MCP config exceeds 256 KiB.");
    return bytes.subarray(0, size);
  } finally { closeSync(fd); }
}

/** The explicit file is operator input; parser diagnostics never echo its bytes. */
export function loadNativeMcpConfiguration(path: string, expectedSha256?: string, options?: { readonly noFollow?: boolean }): LoadedNativeMcpConfiguration {
  const absolute = resolve(path);
  let bytes: Buffer;
  try {
    bytes = readNativeMcpConfigurationBytes(absolute, options?.noFollow);
  } catch (error) {
    if (error instanceof NativeMcpConfigError) throw error;
    return refuse("Could not read the explicit MCP config file.");
  }
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  if (expectedSha256 !== undefined && (!/^[a-f0-9]{64}$/.test(expectedSha256) || expectedSha256 !== sha256)) {
    return refuse("MCP configuration changed from its pinned digest. Review it explicitly before starting another run.", "mcp-config-tampered");
  }
  let value: unknown;
  const text = bytes.toString("utf8");
  try { value = JSON.parse(text); }
  catch { return refuse("MCP config is not valid JSON. File content is withheld."); }
  if (!object(value) || (value.schemaVersion !== 1 && value.schemaVersion !== 2) || !onlyKeys(value, ["schemaVersion", "server", "expectedCatalogDigest", "grants", "pin", "reviewGeneration"]) || !object(value.server)) {
    return refuse("MCP config requires schemaVersion 1 or 2 and one explicit server; unsupported fields are refused.");
  }
  const server = value.server;
  validateSamplingConfiguration(value.schemaVersion, server.sampling, text);
  if (Object.hasOwn(server, "expectedCatalogDigest") || Object.hasOwn(server, "grants")) {
    return refuse("MCP expectedCatalogDigest and grants belong at the top level of the file, next to \"server\", not inside it.");
  }
  if (typeof server.id !== "string" || !/^[a-zA-Z0-9_-]{1,32}$/.test(server.id)) return refuse("MCP server requires a supported explicit id.");
  if (server.timeoutMs !== undefined && (typeof server.timeoutMs !== "number" || !Number.isSafeInteger(server.timeoutMs) || server.timeoutMs < 1 || server.timeoutMs > 300_000)) {
    return refuse("MCP server timeoutMs must be an integer from 1 through 300000.");
  }
  if (server.maxTotalMs !== undefined && (typeof server.maxTotalMs !== "number" || !Number.isSafeInteger(server.maxTotalMs)
    || server.maxTotalMs < ((server.timeoutMs as number | undefined) ?? 30_000) || server.maxTotalMs > NATIVE_MCP_MAX_TOTAL_LIMIT_MS)) {
    return refuse("MCP server maxTotalMs must be an integer from timeoutMs (default 30000) through 3600000.");
  }
  if (server.loading !== undefined && server.loading !== "always" && server.loading !== "when-needed") {
    return refuse("MCP server loading must be always or when-needed.");
  }
  if (server.protocolVersion !== undefined && !isNativeMcpProtocolVersion(server.protocolVersion)) {
    return refuse("MCP server protocolVersion must be 2026-07-28 or a protocol version the installed MCP SDK supports.");
  }
  const http = server.transport === "streamable-http";
  if (http) {
    if (!onlyKeys(server, ["transport", "id", "url", "origin", "headerRefs", "timeoutMs", "maxTotalMs", "loading", "notificationLifetimeMs", "protocolVersion", "auth", "sampling"]) || typeof server.url !== "string" || typeof server.origin !== "string") {
      return refuse("MCP HTTP requires explicit url and origin. Use headerRefs; literal headers and stdio fields are refused.");
    }
    try { nativeMcpHttpEndpoint(server.url, server.origin); }
    catch { return refuse("MCP HTTP requires the exact pinned HTTPS origin, or literal loopback HTTP for development, without URL credentials, query or fragment."); }
    if (server.notificationLifetimeMs !== undefined) {
      if (typeof server.notificationLifetimeMs !== "number") return refuse("MCP HTTP notificationLifetimeMs must be an integer from 1 through 86400000.");
      try { nativeMcpNotificationLifetime(server.notificationLifetimeMs); }
      catch { return refuse("MCP HTTP notificationLifetimeMs must be an integer from 1 through 86400000."); }
    }
    if (server.auth !== undefined) validateOAuthConfiguration(server.auth, server.headerRefs);
  } else {
    if ((server.transport !== undefined && server.transport !== "stdio") || !onlyKeys(server, ["transport", "id", "command", "args", "envRefs", "timeoutMs", "maxTotalMs", "loading", "protocolVersion", "sampling"])
      || typeof server.command !== "string" || !server.command.trim() || /[\x00-\x1f\x7f]/.test(server.command)) {
      return refuse("MCP server requires an id and executable. Use envRefs for credential references; literal env and unsupported server fields are refused.");
    }
    if (server.args !== undefined && (!Array.isArray(server.args) || server.args.length > 256 || server.args.some(arg => typeof arg !== "string" || arg.includes("\0")))) {
      return refuse("MCP server args must be a bounded array of strings without NUL bytes.");
    }
  }
  const references = http ? server.headerRefs : server.envRefs;
  if (references !== undefined) {
    if (!object(references) || Object.keys(references).length > (http ? 32 : 64)) return refuse("MCP credential references must be a bounded map.");
    if (http) {
      try { validateNativeMcpHeaderNames(Object.keys(references)); }
      catch { return refuse("MCP headerRefs has duplicate, invalid or transport-controlled names."); }
    }
    for (const [name, ref] of Object.entries(references)) {
      try {
        if (!http) credentialRef(name);
        if (typeof ref !== "string") throw new Error("Invalid reference");
        credentialRef(ref);
      } catch { return refuse("MCP contains an invalid credential reference. Values are withheld."); }
    }
  }
  if (value.expectedCatalogDigest !== undefined && (typeof value.expectedCatalogDigest !== "string" || !/^[a-f0-9]{64}$/.test(value.expectedCatalogDigest))) {
    return refuse("MCP expectedCatalogDigest must be the reviewed lowercase SHA-256 catalog digest.");
  }
  if (value.grants !== undefined) {
    if (!Array.isArray(value.grants) || value.grants.length > 256) return refuse("MCP grants must be a bounded array of remote tool names and action classes.");
    const names = new Set<string>();
    for (const grant of value.grants) {
      if (!object(grant) || !onlyKeys(grant, ["name", "actionClass", "alias"]) || typeof grant.name !== "string" || !grant.name ||
          typeof grant.actionClass !== "string" || !isActionClass(grant.actionClass) || names.has(grant.name)) {
        return refuse("MCP grants require unique remote tool names and valid explicit action classes.");
      }
      names.add(grant.name);
    }
    try { validateNativeMcpToolAliases(value.grants as unknown as NativeMcpGrant[], value.grants.map(grant => nativeMcpToolName(server.id as string, (grant as NativeMcpGrant).name))); }
    catch { return refuse("MCP tool alias is invalid, reserved or collides with another capability."); }
  }
  if (value.reviewGeneration !== undefined && (typeof value.reviewGeneration !== "number" || !Number.isSafeInteger(value.reviewGeneration)
    || value.reviewGeneration < 1 || value.pin === undefined)) {
    return refuse("A project MCP review generation must be a positive safe integer on a pinned review.");
  }
  if (value.pin !== undefined) {
    try { assertNoDuplicateJsonKeys(text); }
    catch { return refuse("MCP pin configuration has duplicate or invalid JSON keys."); }
    const result = nativeMcpReviewPinSchema.safeParse(value.pin);
    if (!result.success || (http ? result.data.launch !== undefined : result.data.launch === undefined)
      || typeof value.expectedCatalogDigest !== "string" || !Array.isArray(value.grants) || !value.grants.length
      || value.grants.some(grant => !result.data.catalog.tools.some(tool => tool.name === grant.name))) {
      return refuse("MCP pin configuration must match the transport and include a catalog pin for every granted tool.");
    }
  }
  const loaded = Object.freeze({ path: absolute, sha256,
    config: freezeToolArguments(value) as unknown as NativeMcpConfiguration });
  configurationBytes.set(loaded, bytes);
  loadedConfigurations.set(loaded.config, loaded);
  return loaded;
}

function validateSamplingConfiguration(version: 1 | 2, sampling: unknown, text: string): void {
  if (sampling !== undefined && version !== 2) refuse("MCP server sampling requires schemaVersion 2.");
  if (sampling !== undefined && typeof sampling !== "boolean") refuse("MCP server sampling must be a boolean.");
  if (version === 2) {
    try { assertNoDuplicateJsonKeys(text); }
    catch { refuse("MCP configuration contains duplicate keys. File content is withheld."); }
  }
}

export function projectRootForMcpConfig(path: string): string | null {
  let directory = dirname(path);
  let parent = dirname(directory);
  while (directory !== parent) {
    if (basename(directory).toLowerCase() === "mcp" && basename(parent).toLowerCase() === ".amc") return dirname(parent);
    directory = parent;
    parent = dirname(directory);
  }
  return null;
}

/** Opt-in is separate from tool grants. Only the exact loaded bytes can be signed into sampling authority. */
export function nativeMcpSamplingAllowed(loaded: LoadedNativeMcpConfiguration, workspace: string, reportFloorRefusal?: (message: string) => void): boolean {
  if (loaded.config.server.sampling !== true) return false;
  const floor = loadManagedState();
  const refusal = managedExtensionRefusal(floor, "workspaceMcpServers") ?? managedExtensionRefusal(floor, "mcpSampling");
  if (refusal !== null) { reportFloorRefusal?.(refusal); return false; }
  try {
    const path = realpathSync.native(loaded.path), root = realpathSync.native(workspace);
    const folders = [projectRootForMcpConfig(loaded.path), projectRootForMcpConfig(path)];
    if (isWithin(resolve(workspace), loaded.path) || isWithin(root, path)) folders.push(root);
    if ([...new Set(folders)].some(folder => folder !== null && !folderContentVerdict(folder).loaded)) return false;
    const bytes = configurationBytes.get(loaded);
    if (!bytes || createHash("sha256").update(bytes).digest("hex") !== loaded.sha256) return false;
    if (!readNativeMcpConfigurationBytes(loaded.path, true).equals(bytes)) return false;
    const signature = readMcpSignature(workspace, path);
    return verifyAuditorSignatureBytes(workspace, "BUNDLE", bytes, signature).valid;
  } catch { return false; }
}

/** basic/authorization: auth is pinned by the config digest; it never coexists with literal header credentials. */
function validateOAuthConfiguration(auth: unknown, headerRefs: unknown): void {
  if (!object(auth) || auth.kind !== "oauth2"
    || !onlyKeys(auth, ["kind", "clientId", "clientIdMetadataUrl", "allowDynamicRegistration", "scopes", "redirectPort", "allowPrivateNetwork"])) {
    refuse("MCP HTTP auth requires kind \"oauth2\" and only clientId, clientIdMetadataUrl, allowDynamicRegistration, scopes, redirectPort and allowPrivateNetwork.");
  }
  const oauth = auth as Record<string, unknown>;
  if (headerRefs !== undefined) refuse("MCP HTTP auth and headerRefs are exclusive; choose one credential source.");
  if (oauth.clientId !== undefined && (typeof oauth.clientId !== "string" || !/^[\x21-\x7e]{1,256}$/.test(oauth.clientId))) refuse("MCP OAuth clientId must be 1–256 visible ASCII characters.");
  if (oauth.clientIdMetadataUrl !== undefined) {
    let url: URL | undefined;
    try { url = nativeMcpOAuthUrl(oauth.clientIdMetadataUrl, false); } catch { /* refused below */ }
    // client-registration §Client ID Metadata Documents: an https URL with a path component.
    if (!url || url.pathname === "/" || url.search) refuse("MCP OAuth clientIdMetadataUrl must be an HTTPS URL with a path and no query or fragment.");
  }
  if (oauth.allowDynamicRegistration !== undefined && typeof oauth.allowDynamicRegistration !== "boolean") refuse("MCP OAuth allowDynamicRegistration must be a boolean.");
  if (oauth.allowPrivateNetwork !== undefined && typeof oauth.allowPrivateNetwork !== "boolean") refuse("MCP OAuth allowPrivateNetwork must be a boolean.");
  if (oauth.scopes !== undefined && (!Array.isArray(oauth.scopes) || !nativeMcpScopes(oauth.scopes))) refuse("MCP OAuth scopes must be a bounded array of OAuth scope tokens.");
  if (oauth.redirectPort !== undefined && (typeof oauth.redirectPort !== "number" || !Number.isSafeInteger(oauth.redirectPort)
    || oauth.redirectPort < 1024 || oauth.redirectPort > 65_535)) refuse("MCP OAuth redirectPort must be an integer from 1024 through 65535.");
}

/**
 * Where the signed yes of one folder stands. A file of a project has one yes, beside it. Every other file, above all a
 * server that is saved only for one person, has one for each folder, named after the folder's own scope.
 */
export function mcpSignaturePath(workspace: string, path: string): string {
  return projectRootForMcpConfig(path) === null ? `${path}.${workspaceScope(workspace)}.sig` : `${path}.sig`;
}
/** The one signature that AMC wrote before counts as long as this folder has none of its own. */
function readMcpSignature(workspace: string, path: string): Buffer {
  const own = mcpSignaturePath(workspace, path), only = `${path}.sig`;
  try { return readNativeMcpConfigurationBytes(own, true); }
  catch (error) {
    if (own === only || (error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    return readNativeMcpConfigurationBytes(only, true);
  }
}

/** The sidecar is checked against the bounded bytes already parsed into this exact configuration. */
export function nativeMcpConfigSignatureStatus(workspace: string, loaded: LoadedNativeMcpConfiguration): boolean | null {
  let signature: Buffer;
  try { signature = readMcpSignature(workspace, loaded.path); }
  catch (error) { return (error as NodeJS.ErrnoException).code === "ENOENT" ? null : false; }
  const bytes = configurationBytes.get(loaded);
  return bytes !== undefined && sha256Hex(bytes) === loaded.sha256 && verifyAuditorSignatureBytes(workspace, "BUNDLE", bytes, signature).valid;
}

export function mcpReviewRefusalMessage(workspace: string, serverId: string, configDigest: string,
  reason: "config-binding-mismatch" | "config-signature-invalid" | "config-rollback-refused", message: string): string {
  try {
    const session = recordNativeMcpPinAudit(workspace, { serverId, configDigest, reason, status: "launch-refused" });
    return `${message} Evidence session ${session}.`;
  } catch {
    return `${message} Signed evidence could not be recorded.`;
  }
}

/** Match the server-wide binding even if the config now names no grants or only older grants. */
export function nativeMcpGrantBindingStatus(loaded: LoadedNativeMcpConfiguration, snapshot: VerifiedToolsConfigSnapshot): boolean | null {
  if (!snapshot.signatureValid || !snapshot.config) return snapshot.signatureExists ? false : null;
  const bindings = snapshot.config.tools.allowedTools.flatMap(tool => tool.context?.kind === "mcp"
    && tool.context.server.id === loaded.config.server.id && tool.context.server.configSha256 !== undefined
    ? [tool.context.server.configSha256] : []);
  return bindings.length ? bindings.every(digest => digest === loaded.sha256) : null;
}

// Separate namespace within the existing high-water store. The scope is the actual workspace path, never a config claim.
const projectMcpReviewKey = (workspace: string, serverId: string) => `native-mcp-project-review:${workspaceScope(workspace)}:${serverId}`;

export function nextProjectMcpReviewGeneration(workspace: string, serverId: string): number {
  const generation = (readHighWater(projectMcpReviewKey(workspace, serverId))?.sequence ?? 0) + 1;
  if (!Number.isSafeInteger(generation)) return refuse("The MCP review generation is exhausted.");
  return generation;
}

export function projectMcpRollbackStatus(workspace: string, loaded: LoadedNativeMcpConfiguration): "checked" | "not-checkable" | "refused" {
  try {
    return checkHighWater(projectMcpReviewKey(workspace, loaded.config.server.id), loaded.config.reviewGeneration ?? 0, loaded.sha256)
      ? "checked" : "not-checkable";
  } catch { return "refused"; } // An unreadable state is also a refusal.
}

export function recordProjectMcpReview(workspace: string, loaded: LoadedNativeMcpConfiguration): void {
  const generation = loaded.config.reviewGeneration;
  if (generation === undefined || nativeMcpConfigSignatureStatus(workspace, loaded) !== true) {
    return refuse("An authenticated project MCP review with a generation is required to record rollback protection.", "mcp-config-unreviewed");
  }
  try { recordHighWater(projectMcpReviewKey(workspace, loaded.config.server.id), generation, loaded.sha256); }
  catch { return refuse("Project MCP review rollback protection refused this generation. Review the server again.", "mcp-config-tampered"); }
}

// Set once a review binds the signed grants to the config bytes. From then on, on this machine, an unbound grant or
// an unpinned config for that server is an older copy, never "reviewed before pinning". The key is the config's own
// directory (user scope: the user MCP folder, shared by every workspace; project scope: the workspace's folder), so a
// user-scope mark applies wherever that file can be mounted. Same-user state: see docs.
const mcpBindingSeenKey = (loaded: LoadedNativeMcpConfiguration) =>
  `native-mcp-binding-seen:${workspaceScope(dirname(loaded.path))}:${loaded.config.server.id}`;
const MCP_BINDING_SEEN = sha256Hex("native-mcp-binding-seen");

export function recordMcpBindingSeen(loaded: LoadedNativeMcpConfiguration): void {
  recordHighWater(mcpBindingSeenKey(loaded), 1, MCP_BINDING_SEEN);
}

/** Record the mark wherever a valid bound, pinned and signed review is accepted (sign, mount), not only at mcp add. */
export function recordAcceptedMcpBinding(workspace: string, loaded: LoadedNativeMcpConfiguration,
  snapshot: VerifiedToolsConfigSnapshot = loadVerifiedToolsConfigSnapshot(workspace, undefined, { contained: true })): void {
  if (loaded.config.pin !== undefined && nativeMcpGrantBindingStatus(loaded, snapshot) === true
    && nativeMcpConfigSignatureStatus(workspace, loaded) === true) recordMcpBindingSeen(loaded);
}

/**
 * Has nobody in this folder said yes to this server yet? Only the words of a refusal depend on it, never the refusal: without
 * a valid signature of this folder nothing starts. Any entry for the server, with or without a digest, is an earlier yes. So
 * is a file without a pin that this machine knows with one: that is an older copy, and it stays one.
 */
export function mcpNotYetAllowedHere(loaded: LoadedNativeMcpConfiguration, snapshot: VerifiedToolsConfigSnapshot, signature: boolean | null): boolean {
  if (signature === true || nativeMcpGrantBindingStatus(loaded, snapshot) !== null) return false;
  const { server, grants, pin } = loaded.config, names = new Set(grants?.map(grant => nativeMcpToolName(server.id, grant.name)));
  if (snapshot.config?.tools.allowedTools.some(tool => names.has(tool.name) || (tool.context?.kind === "mcp" && tool.context.server.id === server.id))) return false;
  return pin !== undefined || mcpBindingRollbackStatus(loaded, null) !== "refused";
}
/** Is it a file in one of the two places that `amc mcp review <name>` knows? Any other file keeps the general sentences. */
const savedByName = (path: string): boolean => basename(dirname(path)) === "mcp";
export const mcpNotYetWords = (id: string): string => `${id} is not allowed in this folder yet. Look at its tools first: amc mcp review ${id}`;

/** "refused" when this machine saw a bound review and this one is unbound; null when no mark exists here. */
export function mcpBindingRollbackStatus(loaded: LoadedNativeMcpConfiguration, binding: boolean | null): "checked" | "refused" | null {
  let seen: boolean;
  try { seen = readHighWater(mcpBindingSeenKey(loaded)) !== null; }
  catch { return "refused"; } // An unreadable state is also a refusal.
  if (!seen) return null;
  return binding === true && loaded.config.pin !== undefined ? "checked" : "refused";
}

export const MCP_ROLLBACK_WORDS = "MCP review rollback protection refused this configuration: this machine recorded a newer review of this server, so this is an older copy that was put back. Review the server again.";

function loadedMcpProjectRoot(loaded: LoadedNativeMcpConfiguration): string | null {
  const named = projectRootForMcpConfig(loaded.path);
  if (named !== null) return named;
  try { return projectRootForMcpConfig(realpathSync.native(loaded.path)); }
  catch { return null; } // An explicit file outside project scope has no project generation to check.
}

function assertMcpConfigReview(loaded: LoadedNativeMcpConfiguration, workspace: string, snapshot: VerifiedToolsConfigSnapshot): void {
  const message = (reason: Parameters<typeof mcpReviewRefusalMessage>[3], text: string) =>
    mcpReviewRefusalMessage(workspace, loaded.config.server.id, loaded.sha256, reason, text);
  const binding = nativeMcpGrantBindingStatus(loaded, snapshot);
  if (binding === false) return refuse(message("config-binding-mismatch",
    "The signed MCP grants do not match this configuration or could not be verified. Review the server again."), "mcp-config-tampered");
  const signature = nativeMcpConfigSignatureStatus(workspace, loaded);
  const aliases = loaded.config.grants?.some(grant => grant.alias !== undefined) === true;
  if (signature !== true && (aliases || binding === true || loaded.config.pin !== undefined || signature === false)) {
    if (savedByName(loaded.path) && mcpNotYetAllowedHere(loaded, snapshot, signature)) {
      return refuse(mcpNotYetWords(loaded.config.server.id), "mcp-config-unreviewed");
    }
    const refusal = aliases ? "MCP aliases require a valid BUNDLE signature over the exact config bytes in <config>.sig."
      : "The MCP config needs a valid BUNDLE signature over the exact config bytes. Review the server again.";
    return refuse(signature === false && !aliases ? message("config-signature-invalid", refusal) : refusal, "mcp-config-unreviewed");
  }
  if (mcpBindingRollbackStatus(loaded, binding) === "refused") {
    return refuse(message("config-rollback-refused", MCP_ROLLBACK_WORDS), "mcp-config-tampered");
  }
  const project = loadedMcpProjectRoot(loaded);
  if (project !== null && projectMcpRollbackStatus(project, loaded) === "refused") {
    return refuse(message("config-rollback-refused", MCP_ROLLBACK_WORDS), "mcp-config-tampered");
  }
}

/** Run preflight; the signed allowlist remains an independent permission boundary. */
export function requireReviewedNativeMcpGrants(loaded: LoadedNativeMcpConfiguration, workspace: string, _approvalClass: ActionClass): {
  readonly expectedCatalogDigest: string;
  readonly grants: readonly NativeMcpGrant[];
  readonly capabilities: readonly NativeToolCapability[];
} {
  const { expectedCatalogDigest, grants } = loaded.config;
  // A copy that nobody has looked at yet, for example.
  if ((!expectedCatalogDigest || !grants?.length) && savedByName(loaded.path)) return refuse(mcpNotYetWords(loaded.config.server.id), "mcp-config-unreviewed");
  if (!expectedCatalogDigest || !grants?.length) return refuse("Discover and review the MCP catalog, then add its expectedCatalogDigest and explicit grants before running tools.", "mcp-config-unreviewed");
  const snapshot = loadVerifiedToolsConfigSnapshot(workspace, undefined, { contained: true });
  assertMcpConfigReview(loaded, workspace, snapshot);
  if (!snapshot.signatureValid || !snapshot.config) return refuse("MCP mounting requires a verifiable signed tool allowlist; no policy was changed.", "mcp-config-unreviewed");
  try { validateNativeMcpToolAliases(grants, snapshot.config.tools.allowedTools.map(tool => tool.name)); }
  catch { return refuse("MCP tool alias is invalid, reserved or collides with another capability."); }
  const capabilities: NativeToolCapability[] = [];
  for (const grant of grants) {
    const name = nativeMcpToolName(loaded.config.server.id, grant.name);
    const matches = snapshot.config.tools.allowedTools.filter(tool => tool.name === name);
    const allowed = matches.length === 1 ? matches[0] : undefined;
    if (!allowed || allowed.actionClass !== grant.actionClass) return refuse("Each granted MCP tool must already appear under its exact generated name and action class in the signed allowlist. Review mcp-catalog output and update policy explicitly.",
      allowed ? "mcp-grant-class-mismatch" : "mcp-config-unreviewed");
    // Older reviewed MCP grants omitted context. Preserve that format, but an
    // explicit identity must describe this server and transport, never native.
    if (allowed.context && (allowed.context.kind !== "mcp" || allowed.context.server.id !== loaded.config.server.id
      || (allowed.context.server.transport !== undefined && allowed.context.server.transport !== (loaded.config.server.transport ?? "stdio")))) {
      return refuse("The signed MCP context must match the reviewed server identity and transport.", "mcp-config-unreviewed");
    }
    capabilities.push({ name, actionClass: grant.actionClass, ...(allowed.context ? { context: allowed.context } : {}) });
  }
  if (!selectSupportedNativeTools(snapshot).some(tool => tool.name === "tool_search")) {
    return refuse("Deferred MCP tools require native tool_search as READ_ONLY in the signed allowlist. Review and sign discovery separately; no policy was changed.", "mcp-config-unreviewed");
  }
  return { expectedCatalogDigest, grants, capabilities };
}

export interface ReviewedNativeMcpServer {
  readonly config: LoadedNativeMcpConfiguration;
  readonly review: ReturnType<typeof requireReviewedNativeMcpGrants>;
}

/** Several servers in one run, each with its own pinned bytes, digest and grants under the one signed allowlist. Each grant keeps its reviewed action class. */
export function reviewNativeMcpConfigurations(paths: readonly string[], pins: readonly string[] | undefined, workspace: string,
  approvalClass: ActionClass): ReviewedNativeMcpServer[] {
  if (pins !== undefined && pins.length !== paths.length) return refuse("Give one --mcp-config-sha256 per --mcp-config, in the same order.", "mcp-config-unpaired");
  const reviewed: ReviewedNativeMcpServer[] = [];
  for (const [index, path] of paths.entries()) {
    const config = loadNativeMcpConfiguration(path, pins?.[index]);
    if (reviewed.some(entry => entry.config.config.server.id === config.config.server.id)) return refuse("Each --mcp-config must name a distinct server id.", "mcp-config-duplicate");
    reviewed.push({ config, review: requireReviewedNativeMcpGrants(config, workspace, approvalClass) });
  }
  try { validateNativeMcpToolAliases(reviewed.flatMap(entry => entry.review.grants),
    reviewed.flatMap(entry => entry.review.capabilities.map(capability => capability.name))); }
  catch { return refuse("MCP tool alias is invalid, reserved or collides across reviewed servers."); }
  return reviewed;
}

/** Bind only reviewed MCP classes; an empty composition preserves the native approval options. */
export function reviewedNativeMcpApprovalOptions(servers: readonly ReviewedNativeMcpServer[]): Pick<ToolApprovalGateOptions, "reviewedActionClasses"> {
  return servers.length ? { reviewedActionClasses: Object.freeze(Object.fromEntries(servers.flatMap(entry =>
    entry.review.capabilities.map(({ name, actionClass }) => [name, actionClass])))) } : {};
}

export async function resolveNativeMcpServer(config: NativeMcpConfiguration,
  options: Parameters<typeof resolveNativeMcpServerValues>[1]): Promise<NativeMcpServer> {
  const loaded = loadedConfigurations.get(config);
  if (loaded) {
    const snapshot = loadVerifiedToolsConfigSnapshot(options.workspace, undefined, { contained: true });
    assertMcpConfigReview(loaded, options.workspace, snapshot);
    recordAcceptedMcpBinding(options.workspace, loaded, snapshot);
    const project = loadedMcpProjectRoot(loaded);
    if (project !== null && config.reviewGeneration !== undefined) recordProjectMcpReview(project, loaded);
  } else if (config.pin) {
    return refuse("MCP pins require a valid BUNDLE signature over the exact loaded config bytes. Review the server again.", "mcp-config-unreviewed");
  }
  const server = await resolveNativeMcpServerValues(config, options);
  return loaded && config.expectedCatalogDigest && config.grants?.length
    ? bindMcpReview(server, { configDigest: loaded.sha256, ...(config.pin ? { pin: config.pin } : {}) }) : server;
}

/** Values exist only in the private server launch object, never the config/receipt. */
async function resolveNativeMcpServerValues(config: NativeMcpConfiguration, options: {
  readonly workspace: string;
  readonly credentialsHome?: string;
  readonly credentialsFile?: string;
}): Promise<NativeMcpServer> {
  const source = config.server;
  const references = source.transport === "streamable-http" ? source.headerRefs : source.envRefs;
  const version = { ...(source.protocolVersion === undefined ? {} : { protocolVersion: source.protocolVersion }),
    ...(source.maxTotalMs === undefined ? {} : { maxTotalMs: source.maxTotalMs }) };
  const server: NativeMcpServer = source.transport === "streamable-http"
    ? { transport: source.transport, id: source.id, url: source.url, origin: source.origin, ...version,
      ...(source.timeoutMs === undefined ? {} : { timeoutMs: source.timeoutMs }),
      ...(source.notificationLifetimeMs === undefined ? {} : { notificationLifetimeMs: source.notificationLifetimeMs }) }
    : { id: source.id, command: source.command, ...version, ...(source.transport === undefined ? {} : { transport: source.transport }),
      ...(source.args === undefined ? {} : { args: source.args }), ...(source.timeoutMs === undefined ? {} : { timeoutMs: source.timeoutMs }) };
  if (server.transport === "streamable-http" && source.transport === "streamable-http" && source.auth) {
    try {
      const resolveToken = (signal?: AbortSignal) => resolveNativeMcpOAuth({ endpoint: nativeMcpHttpEndpoint(server.url, server.origin),
        config: source.auth!, store: nativeMcpSignIns(options), timeoutMs: source.timeoutMs ?? 30_000, workspace: options.workspace,
        ...(signal ? { signal } : {}) });
      const { accessToken, receipt } = await resolveToken();
      // PXA-19: the transport renews a near-expiry bearer per request through the same issuer/resource-bound resolver.
      return { ...server, headers: { Authorization: `Bearer ${accessToken}` }, auth: receipt, renewAuth: resolveToken };
    } catch (error) {
      if (isEgressRefusal(error)) throw error; // a typed preflight refusal, never an OAuth failure
      throw new NativeMcpConfigError(oauthFailure(error), "mcp-oauth-refused", error instanceof NativeMcpOAuthRefused && error.code === "AUTH_REQUIRED");
    }
  }
  if (references === undefined || Object.keys(references).length === 0) return server;
  let store: LocalCredentialsService | undefined;
  try {
    store = new LocalCredentialsService({ watch: false, projectDir: options.workspace, projectEnvAdmitted, needs: Object.values(references).map(credentialRef),
      ...(options.credentialsHome === undefined ? {} : { homeDir: options.credentialsHome }),
      ...(options.credentialsFile === undefined ? {} : { path: options.credentialsFile }) });
    const values: Record<string, string> = Object.create(null) as Record<string, string>;
    for (const [name, ref] of Object.entries(references)) {
      const value = store.resolve(credentialRef(ref));
      if (value === null) return refuse("An MCP credential reference is not configured. Set it through AMC credentials and retry.", "mcp-credential-unavailable");
      values[name] = value;
    }
    return server.transport === "streamable-http" ? { ...server, headers: values } : { ...server, env: values };
  } catch (error) {
    if (error instanceof NativeMcpConfigError) throw error;
    if (error instanceof CredentialVaultLockedError) return refuse(error.message, "mcp-credential-unavailable");
    return refuse("Could not resolve the MCP credential references. Inspect credential metadata separately; values and file content are withheld.", "mcp-credential-unavailable");
  } finally { await store?.close(); }
}

/** The sign-ins of this person's tool services. */
export function nativeMcpSignIns(options: { readonly workspace: string; readonly credentialsHome?: string; readonly credentialsFile?: string }): NativeMcpOAuthTokenStore {
  return new NativeMcpOAuthTokenStore({ projectDir: options.workspace, projectEnvAdmitted,
    ...(options.credentialsHome === undefined ? {} : { homeDir: options.credentialsHome }),
    ...(options.credentialsFile === undefined ? {} : { path: options.credentialsFile }) });
}

function oauthFailure(error: unknown): string {
  return error instanceof NativeMcpOAuthRefused ? error.message
    : "MCP OAuth authorization could not be completed; tokens, codes and server responses are withheld.";
}

/**
 * The only interactive OAuth path: `amc mcp add`, `review` and `login`, and `amc agent-loop mcp-catalog --authorize`.
 * It prints the authorization URL (never opens a browser), stores the grant,
 * then reads the catalog with it, stepping up scopes at most twice.
 */
export async function authorizeNativeMcpCatalog(config: NativeMcpConfiguration, options: {
  readonly workspace: string;
  readonly credentialsHome?: string;
  readonly credentialsFile?: string;
  readonly onAuthorizationUrl: (url: string) => void;
  readonly mayRegister?: (host: string) => Promise<boolean>;
  /** Told after each sign-in that went through, before the server is asked anything. */
  readonly onSignedIn?: (receipt: NativeMcpOAuthReceipt) => void;
  readonly signal?: AbortSignal;
}): Promise<{ readonly server: NativeMcpServer; readonly catalog: NativeMcpCatalog }> {
  const loaded = loadedConfigurations.get(config);
  if (loaded) assertMcpConfigReview(loaded, options.workspace, loadVerifiedToolsConfigSnapshot(options.workspace, undefined, { contained: true }));
  const source = config.server;
  if (source.transport !== "streamable-http" || !source.auth) return refuse("--authorize requires a streamable-http server with auth.kind \"oauth2\".");
  const { auth, timeoutMs = 30_000 } = source;
  const endpoint = nativeMcpHttpEndpoint(source.url, source.origin);
  const store = nativeMcpSignIns(options);
  let receipt: NativeMcpOAuthReceipt | undefined;
  const authorize = async (extraScopes?: readonly string[]) => {
    try {
      receipt = await authorizeNativeMcpOAuth({ endpoint, config: auth, store, timeoutMs, onAuthorizationUrl: options.onAuthorizationUrl,
        workspace: options.workspace, ...(options.mayRegister ? { mayRegister: options.mayRegister } : {}), ...(extraScopes ? { extraScopes } : {}), ...(options.signal ? { signal: options.signal } : {}) });
    } catch (error) {
      if (isEgressRefusal(error)) throw error;
      refuse(oauthFailure(error));
    }
    if (receipt) options.onSignedIn?.(receipt);
  };
  await authorize();
  let server: NativeMcpServer | undefined;
  const catalog = await withNativeMcpOAuthStepUp({
    run: async () => { server = await resolveNativeMcpServer(config, options); return discoverNativeMcpCatalog(server, options.workspace, options.signal); },
    requiredScopes: error => error instanceof NativeMcpHttpRefused ? error.requiredScopes : undefined,
    reauthorize: authorize,
    granted: () => receipt?.scopes ?? []
  });
  return { server: server!, catalog };
}
