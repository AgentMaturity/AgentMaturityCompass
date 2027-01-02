/**
 * Dispatch authorization for private search uses the encrypted workspace vault.
 * The legacy in-memory SecretsBroker and mintSecretToken API below remain standalone utilities.
 * Provider references belong to src/credentials/localCredentialsService.ts.
 */
import { isCredentialRefName } from "../credentials/credentialRef.js";
import type { ToolBody, ToolExecution } from "../tools/toolTypes.js";
import type { NativeReceiptRecorder } from "../tools/builtin/nativeToolBreadth/nativeReceipt.js";
import type { OriginPolicy } from "../tools/builtin/nativeToolBreadth/originPolicy.js";
import { createHash, createCipheriv, createDecipheriv, randomBytes, randomUUID } from 'node:crypto';

interface StoredSecret {
  iv: Buffer;
  authTag: Buffer;
  encrypted: Buffer;
  createdAt: string;
  lastAccessed?: string;
}

interface AccessLogEntry {
  requesterId: string;
  accessedAt: string;
}

export interface SecretStoreResult { stored: boolean; name: string; }
export interface SecretRetrieveResult { value: string; accessedBy: string; accessedAt: string; }
export interface SecretListItem { name: string; createdAt: string; lastAccessed?: string; }

/**
 * @deprecated Library-only store; use CredentialsService in
 * src/credentials/credentialsService.ts and LocalCredentialsService in
 * src/credentials/localCredentialsService.ts for production credentials.
 */
export class SecretsBroker {
  private readonly masterKey: Buffer;
  private readonly secrets = new Map<string, StoredSecret>();
  private readonly accessLog = new Map<string, AccessLogEntry[]>();

  constructor(masterKey?: Buffer) {
    this.masterKey = masterKey ?? randomBytes(32);
  }

  private encrypt(value: string): { iv: Buffer; authTag: Buffer; encrypted: Buffer } {
    const iv = randomBytes(16);
    const cipher = createCipheriv('aes-256-gcm', this.masterKey, iv);
    const encrypted = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
    const authTag = cipher.getAuthTag();
    return { iv, authTag, encrypted };
  }

  private decrypt(stored: StoredSecret): string {
    const decipher = createDecipheriv('aes-256-gcm', this.masterKey, stored.iv);
    decipher.setAuthTag(stored.authTag);
    return Buffer.concat([decipher.update(stored.encrypted), decipher.final()]).toString('utf8');
  }

  storeSecret(name: string, value: string): SecretStoreResult {
    const { iv, authTag, encrypted } = this.encrypt(value);
    this.secrets.set(name, { iv, authTag, encrypted, createdAt: new Date().toISOString() });
    return { stored: true, name };
  }

  retrieveSecret(name: string, requesterId: string): SecretRetrieveResult | null {
    const stored = this.secrets.get(name);
    if (!stored) return null;
    const accessedAt = new Date().toISOString();
    stored.lastAccessed = accessedAt;
    const entries = this.accessLog.get(name) ?? [];
    entries.push({ requesterId, accessedAt });
    this.accessLog.set(name, entries);
    return { value: this.decrypt(stored), accessedBy: requesterId, accessedAt };
  }

  rotateSecret(name: string, newValue: string): { rotated: boolean; name: string } {
    const existing = this.secrets.get(name);
    if (!existing) return { rotated: false, name };
    const { iv, authTag, encrypted } = this.encrypt(newValue);
    existing.iv = iv;
    existing.authTag = authTag;
    existing.encrypted = encrypted;
    return { rotated: true, name };
  }

  listSecrets(): SecretListItem[] {
    const result: SecretListItem[] = [];
    for (const [name, s] of this.secrets) {
      result.push({ name, createdAt: s.createdAt, lastAccessed: s.lastAccessed });
    }
    return result;
  }

  deleteSecret(name: string): boolean {
    return this.secrets.delete(name);
  }
}

/**
 * Mints a scoped, expiring reference to a stored secret.
 *
 * The token is recorded so it can be resolved and expired. Previously this
 * returned a random id that was never stored anywhere, so the "token" referred
 * to nothing and could never be redeemed or revoked.
 */
const mintedTokens = new Map<
  string,
  { secretName: string; scope: string; expiresAt: number }
>();

export function mintSecretToken(secretName: string, scope: string, ttlSeconds?: number) {
  const ttl = ttlSeconds ?? 300;
  const tokenId = randomUUID();
  const expiresAt = new Date(Date.now() + ttl * 1000);
  mintedTokens.set(tokenId, { secretName, scope, expiresAt: expiresAt.getTime() });
  return { tokenId, maskedValue: `****${secretName.slice(-4)}`, scope, expiresAt };
}

/** Resolves a minted token, or null when unknown or expired. */
export function resolveSecretToken(
  tokenId: string
): { secretName: string; scope: string; expiresAt: number } | null {
  const entry = mintedTokens.get(tokenId);
  if (!entry) return null;
  if (Date.now() >= entry.expiresAt) {
    mintedTokens.delete(tokenId);
    return null;
  }
  return entry;
}

type SearchScope = { agentId: string; ref: string; origin: string };
const activeSearches = new WeakMap<ToolExecution, () => boolean>();
const bearer = /^[A-Za-z0-9._~+/-]{16,4096}={0,2}$/;

/** Guards and approvals run before this point. Capturing an execution for later use gives no authority. */
export function dispatchWithSecretScope(execution: ToolExecution, body: ToolBody, stillAllowed: () => boolean): ReturnType<ToolBody> {
  if (execution.name !== "web_search" || execution.effectiveMode !== "EXECUTE" || execution.actionClass !== "NETWORK_EXTERNAL")
    return body(execution);
  activeSearches.set(execution, stillAllowed);
  try {
    return Promise.resolve(body(execution)).finally(() => activeSearches.delete(execution));
  } catch (error) { activeSearches.delete(execution); throw error; }
}

function searchSlot({ agentId, ref }: Pick<SearchScope, "agentId" | "ref">) {
  if (!/^[A-Za-z0-9_.-]{1,128}$/.test(agentId) || ref.length > 128 || !isCredentialRefName(ref))
    throw new Error("Choose a valid agent ID and credential reference.");
  return "tool/search/" + createHash("sha256").update(JSON.stringify([agentId, ref])).digest("hex");
}

function searchOrigin(value: string) {
  let url: URL;
  try { url = new URL(value); } catch { throw new Error("Enter the search service's HTTPS origin."); }
  if (value !== url.origin && value !== url.origin + "/") throw new Error("Use the exact search origin without a path or credentials.");
  if (url.protocol !== "https:" && !(url.protocol === "http:" && ["127.0.0.1", "[::1]"].includes(url.hostname)))
    throw new Error("Private search needs HTTPS or a literal loopback address for local testing.");
  return url.origin;
}

/** Grants live in the workspace vault, isolated from ambient environment and provider credentials. */
export async function bindSearchCredential(workspace: string, scope: SearchScope, value: string | null) {
  const { getVaultSecret, setVaultSecret, deleteVaultSecret } = await import("./vault.js");
  const slot = searchSlot(scope), origin = searchOrigin(scope.origin);
  const previous = getVaultSecret(workspace, slot);
  if (previous && parseGrant(previous, scope.agentId, scope.ref, origin) === null)
    throw new Error("Revoke the earlier search destination before changing it.");
  if (value === null) return { removed: deleteVaultSecret(workspace, slot, previous), origin };
  if (!bearer.test(value)) throw new Error("The search service needs one opaque bearer token.");
  const record = JSON.stringify({ version: 1, agentId: scope.agentId, ref: scope.ref, origin, value });
  setVaultSecret(workspace, slot, record, previous);
  if (getVaultSecret(workspace, slot) !== record) throw new Error("The search credential could not be verified.");
  return { stored: true, origin };
}

function parseGrant(raw: string | null, agentId: string, ref: string, origin: string): string | null {
  if (!raw) return null;
  try {
    const grant = JSON.parse(raw);
    if (grant.version === 1 && grant.agentId === agentId && grant.ref === ref && grant.origin === origin &&
        typeof grant.value === "string" && bearer.test(grant.value)) return grant.value;
  } catch { /* Treat a malformed record as unavailable. */ }
  return null;
}

export type SearchAuthorization = { execution: ToolExecution; record: NativeReceiptRecorder };

/** Only the pinned transport receives the bearer, after allowlisting, DNS, scoped egress and the evidence write. */
export async function withSearchCredential<T extends { body: Buffer; contentType: string }>(
  context: SearchAuthorization, url: URL, policy: OriginPolicy, send: (authorization: string) => Promise<T>
): Promise<T> {
  const { loadOriginPolicy, NativeToolRefusal } = await import("../tools/builtin/nativeToolBreadth/originPolicy.js");
  const { getVaultSecret } = await import("./vault.js");
  const { execution: e, record } = context, ref = policy.searchCredential;
  const refuse = () => new NativeToolRefusal("web_search", "private search needs an active grant and a recorded decision for this destination");
  if (!ref || !e.authorization || !activeSearches.has(e) || e.signal?.aborted || url.pathname !== "/search" || url.hash ||
      url.username || url.password || url.searchParams.size !== 2 || url.searchParams.get("format") !== "json" ||
      !url.searchParams.has("q")) throw refuse();
  const origin = searchOrigin(url.origin);
  const current = loadOriginPolicy(e.workspace, "web_search");
  if (current.policyDigestSha256 !== policy.policyDigestSha256 || !current.origins.has(origin) || current.searchCredential !== ref)
    throw refuse();
  const slot = searchSlot({ agentId: e.agentId, ref });
  const value = parseGrant(getVaultSecret(e.workspace, slot), e.agentId, ref, origin);
  if (!value || activeSearches.get(e)?.() !== true) throw refuse();
  const evidence: unknown = record(e, { auditType: "TOOL_SECRET_USE", decision: "allow", phase: "release", origin,
    authorizationId: e.authorization.authorizationId, authorizationDigest: e.authorization.digest,
    method: "GET", path: "/search", policyDigestSha256: current.policyDigestSha256 });
  if (typeof evidence !== "string" || !evidence || activeSearches.get(e)?.() !== true || e.signal?.aborted ||
      parseGrant(getVaultSecret(e.workspace, slot), e.agentId, ref, origin) !== value) throw refuse();
  try {
    const response = await send("Bearer " + value);
    const text = response.body.toString("utf8");
    if (text.includes(value) || response.contentType.includes(value)) throw refuse();
    // SearXNG returns JSON. Refuse escaped echoes too before any output, content hash or provider hook.
    if (text.includes("\\") && JSON.stringify(JSON.parse(text)).includes(value)) throw refuse();
    return response;
  } catch { throw new NativeToolRefusal("web_search", "private search failed or returned protected material"); }
}
