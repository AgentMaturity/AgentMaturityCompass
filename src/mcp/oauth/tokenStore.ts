/**
 * OAuth grants for MCP HTTP servers live in the AMC credential store (its
 * file-permission checks and lock apply), one entry per issuer and canonical
 * resource (spec 2026-07-28, basic/authorization/client-registration
 * §Authorization Server Binding). Values never leave this module except as the
 * access token for the transport's private header snapshot.
 */
import { createHash } from "node:crypto";
import { credentialRef, credentialRefName, type CredentialRef } from "../../credentials/credentialRef.js";
import { covers } from "./discovery.js";
import { LocalCredentialsService, type LocalCredentialsOptions } from "../../credentials/localCredentialsService.js";

export interface NativeMcpOAuthGrant {
  readonly v: 1;
  readonly issuer: string;
  readonly resource: string;
  readonly clientId: string;
  readonly scopes: readonly string[];
  readonly accessToken: string;
  readonly refreshToken?: string;
  /** ISO time; absent when the authorization server gave no lifetime. */
  readonly expiresAt?: string;
}

const PREFIX = "AMC_MCP_OAUTH_";
export function nativeMcpOAuthGrantRef(issuer: string, resource: string): CredentialRef {
  const digest = createHash("sha256").update(JSON.stringify([issuer, resource])).digest("hex");
  return credentialRef(`${PREFIX}${digest.slice(0, 32).toUpperCase()}`);
}

function parse(value: string | null, issuer: string, resource: string): NativeMcpOAuthGrant | null {
  if (value === null) return null;
  try {
    const grant = JSON.parse(value) as NativeMcpOAuthGrant;
    // The entry must name the same issuer and resource it is keyed under.
    if (grant?.v !== 1 || grant.issuer !== issuer || grant.resource !== resource || typeof grant.accessToken !== "string"
      || typeof grant.clientId !== "string" || !Array.isArray(grant.scopes)) return null;
    return grant;
  } catch { return null; }
}

export class NativeMcpOAuthTokenStore {
  constructor(private readonly options: Omit<LocalCredentialsOptions, "watch">) {}

  private async with<T>(operation: (store: LocalCredentialsService) => Promise<T> | T): Promise<T> {
    const store = new LocalCredentialsService({ ...this.options, watch: false });
    try { return await operation(store); } finally { await store.close(); }
  }

  load(issuer: string, resource: string): Promise<NativeMcpOAuthGrant | null> {
    return this.with(store => parse(store.resolve(nativeMcpOAuthGrantRef(issuer, resource)), issuer, resource));
  }

  save(grant: NativeMcpOAuthGrant): Promise<void> {
    return this.with(store => store.set(nativeMcpOAuthGrantRef(grant.issuer, grant.resource), JSON.stringify(grant)));
  }

  /**
   * The address that each sign-in which counts for this server was given for. A sign-in can name only the beginning of the address,
   * so it is the same check as when it is used. Nobody is called.
   */
  resourcesFor(endpoint: URL): Promise<string[]> {
    return this.with(store => this.entriesFor(store, endpoint).map(entry => entry.resource));
  }

  /** Forgets every sign-in that counts for this server, on this computer alone. Says what the service was and which rights it gave. */
  remove(endpoint: URL): Promise<{ readonly issuer: string; readonly scopes: readonly string[] }[]> {
    return this.with(async store => {
      const entries = this.entriesFor(store, endpoint);
      for (const { ref } of entries) await store.unset(ref);
      return entries.map(({ issuer, scopes }) => ({ issuer, scopes }));
    });
  }

  private entriesFor(store: LocalCredentialsService, endpoint: URL): { ref: CredentialRef; issuer: string; resource: string; scopes: readonly string[] }[] {
    return store.names().filter(ref => credentialRefName(ref).startsWith(PREFIX)).flatMap(ref => {
      let named: Partial<NativeMcpOAuthGrant> | null;
      try { named = JSON.parse(store.resolve(ref) ?? "null") as Partial<NativeMcpOAuthGrant> | null; } catch { return []; }
      if (typeof named?.issuer !== "string" || !covers(endpoint, named.resource)) return [];
      return [{ ref, issuer: named.issuer, resource: named.resource, scopes: Array.isArray(named.scopes) ? named.scopes : [] }];
    });
  }

  /**
   * Re-reads the grant under the credential store's cross-process lock and
   * stores what `compute` returns before releasing it (PXA-18). A peer's
   * rotation is therefore seen instead of redeeming the old refresh token again.
   */
  modify<T>(issuer: string, resource: string,
    compute: (grant: NativeMcpOAuthGrant | null) => Promise<{ readonly grant?: NativeMcpOAuthGrant; readonly result: T }>,
    lockTimeoutMs?: number): Promise<T> {
    return this.with(store => store.modify(nativeMcpOAuthGrantRef(issuer, resource), async current => {
      const { grant, result } = await compute(parse(current, issuer, resource));
      return { result, ...(grant ? { value: JSON.stringify(grant) } : {}) };
    }, lockTimeoutMs === undefined ? {} : { lockTimeoutMs }));
  }
}
