/**
 * OAuth 2.1 client for MCP HTTP servers (spec 2026-07-28, basic/authorization).
 * Interactive authorization runs only while a person waits for it: `amc mcp add`, `review` and `login` in a terminal, or
 * `amc agent-loop mcp-catalog --authorize`;
 * every other run uses a stored or refreshed grant or fails with AUTH_REQUIRED.
 * Tokens and codes are never logged, put in a URL or returned in a receipt.
 */
import { createHash, randomBytes } from "node:crypto";
import { createServer, type ServerResponse } from "node:http";
import { AI_COMPANIES } from "../../llm/aiCompanies.js";
import { nativeRouteDefaults } from "../../llm/nativeRouteDefaults.js";
import { requestUrl } from "../../utils/controlHttpResponses.js";
import {
  NATIVE_MCP_AUTHORIZE_HINT, NativeMcpOAuthRefused, discoverNativeMcpAuthorizationServer, discoverNativeMcpProtectedResource, isLoopbackHttp, nativeMcpOAuthNetwork, type NativeMcpOAuthNetwork,
  nativeMcpOAuthChallenge, nativeMcpOAuthFetch, nativeMcpOAuthUrl, nativeMcpScopes,
  type NativeMcpAuthorizationServer, type NativeMcpProtectedResource
} from "./discovery.js";
import type { NativeMcpOAuthGrant, NativeMcpOAuthTokenStore } from "./tokenStore.js";

export interface NativeMcpOAuthConfig {
  readonly kind: "oauth2";
  /** Pre-registered public client id for this authorization server. */
  readonly clientId?: string;
  /** HTTPS Client ID Metadata Document URL the operator hosts. */
  readonly clientIdMetadataUrl?: string;
  /** Deprecated RFC 7591 registration; off unless the operator enables it. */
  readonly allowDynamicRegistration?: boolean;
  readonly scopes?: readonly string[];
  /** Loopback callback port; an ephemeral port when absent. */
  readonly redirectPort?: number;
  /** Operator opt-in: OAuth hosts on private or non-public addresses are allowed (internal deployments). */
  readonly allowPrivateNetwork?: boolean;
}
/** What a receipt may say about a grant: never the token. */
export interface NativeMcpOAuthReceipt {
  readonly issuer: string;
  readonly scopes: readonly string[];
  readonly tokenExpiresAt: string | null;
}

const CALLBACK_TIMEOUT_MS = 5 * 60 * 1000;
/** A grant this close to expiry is refreshed before use, at mount and per request. */
export const NATIVE_MCP_OAUTH_REFRESH_MARGIN_MS = 60_000;
/** A peer refresher holds the credential lock for at most its token request; wait that long plus the normal lock wait. */
const REFRESH_LOCK_SLACK_MS = 5_000;
export const NATIVE_MCP_OAUTH_STEP_UPS = 2;

const refuse = (message: string, code: "AUTH_REQUIRED" | "REFUSED" = "REFUSED"): never => { throw new NativeMcpOAuthRefused(message, code); };
const base64url = (bytes: Buffer) => bytes.toString("base64url");
const union = (...lists: (readonly string[] | undefined)[]) => [...new Set(lists.flatMap(list => list ?? []))];

export function nativeMcpOAuthReceipt(grant: NativeMcpOAuthGrant): NativeMcpOAuthReceipt {
  return { issuer: grant.issuer, scopes: [...grant.scopes], tokenExpiresAt: grant.expiresAt ?? null };
}

interface Discovered {
  readonly resource: NativeMcpProtectedResource; readonly server: NativeMcpAuthorizationServer; readonly network: NativeMcpOAuthNetwork;
  readonly challengeScopes?: readonly string[];
}
async function discover(endpoint: URL, config: NativeMcpOAuthConfig, timeoutMs: number, workspace: string | undefined): Promise<Discovered> {
  const network = nativeMcpOAuthNetwork(endpoint, { ...(config.allowPrivateNetwork === undefined ? {} : { allowPrivateNetwork: config.allowPrivateNetwork }),
    ...(workspace === undefined ? {} : { workspace }) });
  const challenge = await nativeMcpOAuthChallenge(endpoint, timeoutMs, network);
  const resource = await discoverNativeMcpProtectedResource(endpoint, challenge, timeoutMs, network);
  const server = await discoverNativeMcpAuthorizationServer(resource.authorizationServer, network, timeoutMs);
  return { resource, server, network, ...(challenge.scopes ? { challengeScopes: challenge.scopes } : {}) };
}

/** OAuth 2.1 §3.2.3 token response; only Bearer tokens that fit one header line are accepted. */
async function tokenRequest(server: NativeMcpAuthorizationServer, form: Record<string, string>, network: NativeMcpOAuthNetwork, timeoutMs: number) {
  const { status, body } = await nativeMcpOAuthFetch(nativeMcpOAuthUrl(server.tokenEndpoint, network.development), { method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" }, body: new URLSearchParams(form).toString() }, timeoutMs, network);
  const token = body as Record<string, unknown> | undefined;
  if (status !== 200 || !token || typeof token !== "object") return refuse(`MCP OAuth token endpoint refused the request (HTTP ${status}); nothing was stored.`, "AUTH_REQUIRED");
  const { access_token: accessToken, token_type: tokenType, refresh_token: refreshToken, expires_in: expiresIn } = token;
  if (typeof accessToken !== "string" || !/^[\x21-\x7e]{1,8192}$/.test(accessToken) || typeof tokenType !== "string" || tokenType.toLowerCase() !== "bearer"
    || (refreshToken !== undefined && (typeof refreshToken !== "string" || !refreshToken || refreshToken.length > 8192))
    || (expiresIn !== undefined && (typeof expiresIn !== "number" || !Number.isSafeInteger(expiresIn) || expiresIn < 0))) {
    return refuse("MCP OAuth token response is not a usable Bearer token; nothing was stored.");
  }
  return { accessToken, ...(typeof refreshToken === "string" ? { refreshToken } : {}),
    ...(typeof expiresIn === "number" ? { expiresAt: new Date(Date.now() + expiresIn * 1000).toISOString() } : {}),
    scopes: nativeMcpScopes(token.scope) };
}

/** The last two parts of a host, which are the company's own name for all of these. */
const siteOf = (host: string): string => host.toLowerCase().replace(/\.$/, "").split(".").slice(-2).join(".");
/** The AI companies that AMC knows, by the sites of their AIs and their key pages, and two that only people visit. */
const AI_SITES: ReadonlySet<string> = new Set(["claude.ai", "chatgpt.com",
  ...AI_COMPANIES.flatMap(({ id, keyPage }) => [keyPage, nativeRouteDefaults(id)?.defaultBaseUrl ?? keyPage]).map(address => siteOf(new URL(address).hostname))]);

/** client-registration §priority: pre-registered, then CIMD when advertised, then opt-in DCR. */
async function clientIdFor(config: NativeMcpOAuthConfig, server: NativeMcpAuthorizationServer, redirectUri: string, network: NativeMcpOAuthNetwork, timeoutMs: number,
  mayRegister?: (host: string) => Promise<boolean>): Promise<string> {
  if (config.clientId) return config.clientId;
  if (config.clientIdMetadataUrl && server.clientIdMetadataDocumentSupported) return config.clientIdMetadataUrl;
  if (!config.allowDynamicRegistration && !mayRegister) {
    return refuse("No usable MCP OAuth client: set auth.clientId, or auth.clientIdMetadataUrl for an authorization server that supports Client ID Metadata Documents. Dynamic client registration is off unless auth.allowDynamicRegistration is true.");
  }
  if (!server.registrationEndpoint) return refuse("The MCP authorization server offers no dynamic client registration endpoint. It signs in only programs that it knows: ask the service for a client ID and give it with --client-id.");
  const registration = nativeMcpOAuthUrl(server.registrationEndpoint, network.development);
  // AMC never makes itself known to an AI company, also not after a yes.
  if ([registration.hostname, new URL(server.issuer).hostname].some(host => AI_SITES.has(siteOf(host)))) {
    return refuse("The sign-in of this service belongs to an AI company, and AMC does not make itself known there. If you have a client ID of the service, give it with --client-id.");
  }
  if (!config.allowDynamicRegistration && !(await mayRegister!(registration.host))) return refuse("AMC did not register with this service, so there is no sign-in. If you have a client ID of the service, give it with --client-id.");
  // client-registration §Dynamic Client Registration: a CLI is a native application.
  const { status, body } = await nativeMcpOAuthFetch(registration, { method: "POST",
    headers: { "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify({ client_name: "AMC governed MCP client", redirect_uris: [redirectUri], application_type: "native",
      grant_types: ["authorization_code", "refresh_token"], response_types: ["code"], token_endpoint_auth_method: "none" }) }, timeoutMs, network);
  const registered = body as Record<string, unknown> | undefined;
  if ((status !== 200 && status !== 201) || typeof registered?.client_id !== "string" || !registered.client_id) {
    return refuse(`MCP OAuth dynamic client registration was refused (HTTP ${status}).`);
  }
  if (registered.client_secret !== undefined) return refuse("MCP OAuth registration issued a confidential client; configure a pre-registered public auth.clientId instead.");
  return registered.client_id;
}

/** Loopback redirect only (security-considerations §Communication Security); first callback wins. Its window waits for `tell`, so it never says more than what happened. */
async function loopbackCallback(port: number, signal?: AbortSignal) {
  let settle!: (value: URLSearchParams | Error) => void;
  const outcome = new Promise<URLSearchParams | Error>(resolve => { settle = resolve; });
  let person: ServerResponse | undefined;
  const server = createServer((request, response) => {
    const url = requestUrl(request, response);
    if (!url) return;
    if (request.method !== "GET" || url.pathname !== "/callback") { response.writeHead(404).end(); return; }
    response.writeHead(person ? 409 : 200, { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" });
    if (person) { response.end("This sign-in is over. Close this window and go back to AMC."); return; }
    person = response;
    settle(url.searchParams);
  });
  await new Promise<void>((resolve, reject) => { server.once("error", reject); server.listen(port, "127.0.0.1", () => resolve()); })
    .catch(() => refuse("Could not listen on the loopback OAuth redirect port."));
  const address = server.address();
  const timer = setTimeout(() => settle(new NativeMcpOAuthRefused("MCP OAuth authorization was not completed in time.", "AUTH_REQUIRED")), CALLBACK_TIMEOUT_MS);
  const abort = () => settle(new NativeMcpOAuthRefused("MCP OAuth authorization was cancelled.", "AUTH_REQUIRED"));
  signal?.addEventListener("abort", abort, { once: true });
  return {
    redirectUri: `http://127.0.0.1:${typeof address === "object" && address ? address.port : port}/callback`,
    wait: async () => { const value = await outcome; if (value instanceof Error) throw value; return value; },
    tell: async (text: string) => {
      if (!person || person.destroyed) return;
      await new Promise<void>(resolve => { person!.once("close", resolve).end(text, () => resolve()); });
    },
    close: () => { clearTimeout(timer); signal?.removeEventListener("abort", abort); server.closeAllConnections(); server.close(); }
  };
}

/**
 * authorization §Authorization Response Validation (RFC 9207 table) and
 * security-considerations §Open Redirection (state). Server error text is never shown.
 */
export function validateNativeMcpAuthorizationResponse(params: URLSearchParams, state: string, server: NativeMcpAuthorizationServer): string {
  if (params.get("state") !== state) return refuse("MCP OAuth response did not carry the expected state; it was discarded.", "AUTH_REQUIRED");
  const iss = params.get("iss");
  if (iss !== null ? iss !== server.issuer : server.issParameterSupported) {
    return refuse("MCP OAuth response issuer (iss) did not match the recorded authorization server; it was discarded.", "AUTH_REQUIRED");
  }
  if (params.has("error")) return refuse("The MCP authorization server did not grant access.", "AUTH_REQUIRED");
  const code = params.get("code");
  if (!code || code.length > 4096) return refuse("MCP OAuth response carried no authorization code.", "AUTH_REQUIRED");
  return code;
}

/** Interactive authorization: PKCE S256, state, resource indicator, iss check, token exchange, store. */
export async function authorizeNativeMcpOAuth(options: {
  readonly endpoint: URL;
  readonly config: NativeMcpOAuthConfig;
  readonly store: NativeMcpOAuthTokenStore;
  readonly timeoutMs: number;
  /** Step-up: previously requested scopes plus the latest challenge. */
  readonly extraScopes?: readonly string[];
  readonly onAuthorizationUrl: (url: string) => void;
  /** Asked with the receiving host before AMC tells it its name and return address, unless the config allows that already. Without it: no registration. */
  readonly mayRegister?: (host: string) => Promise<boolean>;
  readonly signal?: AbortSignal;
  /** The operator's workspace: its residency registry and kill switch govern every OAuth request. */
  readonly workspace?: string;
}): Promise<NativeMcpOAuthReceipt> {
  const { endpoint, config, timeoutMs } = options;
  const development = isLoopbackHttp(endpoint);
  const { resource, server, network, challengeScopes } = await discover(endpoint, config, timeoutMs, options.workspace);
  // authorization §Scope Selection Strategy: the challenge, else scopes_supported; plus operator scopes and step-up scopes.
  const scopes = union(config.scopes, challengeScopes ?? resource.scopesSupported, options.extraScopes);
  const callback = await loopbackCallback(config.redirectPort ?? 0, options.signal);
  try {
    const clientId = await clientIdFor(config, server, callback.redirectUri, network, timeoutMs, options.mayRegister);
    const verifier = base64url(randomBytes(32));
    const state = base64url(randomBytes(16));
    const url = nativeMcpOAuthUrl(server.authorizationEndpoint, development);
    for (const [name, value] of Object.entries({ response_type: "code", client_id: clientId, redirect_uri: callback.redirectUri,
      code_challenge: base64url(createHash("sha256").update(verifier).digest()), code_challenge_method: "S256", state,
      resource: resource.resource, ...(scopes.length ? { scope: scopes.join(" ") } : {}) })) url.searchParams.set(name, value);
    options.onAuthorizationUrl(url.href);
    const code = validateNativeMcpAuthorizationResponse(await callback.wait(), state, server);
    const token = await tokenRequest(server, { grant_type: "authorization_code", code, redirect_uri: callback.redirectUri,
      client_id: clientId, code_verifier: verifier, resource: resource.resource }, network, timeoutMs);
    const grant: NativeMcpOAuthGrant = { v: 1, issuer: server.issuer, resource: resource.resource, clientId,
      scopes: token.scopes ?? scopes, accessToken: token.accessToken,
      ...(token.refreshToken ? { refreshToken: token.refreshToken } : {}), ...(token.expiresAt ? { expiresAt: token.expiresAt } : {}) };
    await options.store.save(grant);
    await callback.tell("Signed in. You can close this window and go back to AMC.");
    return nativeMcpOAuthReceipt(grant);
  } catch (error) {
    await callback.tell("That did not work. Close this window. AMC says why.");
    throw error;
  } finally { callback.close(); }
}

/**
 * Non-interactive use: rediscover the server's current issuer, then use only
 * the grant stored for that issuer and resource, refreshing it when it is due.
 * A token is therefore never sent to a server whose authorization server did not issue it.
 */
export async function resolveNativeMcpOAuth(options: {
  readonly endpoint: URL;
  readonly config: NativeMcpOAuthConfig;
  readonly store: NativeMcpOAuthTokenStore;
  readonly timeoutMs: number;
  readonly workspace?: string;
  /** Stops waiting only; a refresh already under way is still completed and stored. */
  readonly signal?: AbortSignal;
}): Promise<{ readonly accessToken: string; readonly receipt: NativeMcpOAuthReceipt }> {
  const { endpoint, config, store, timeoutMs } = options;
  const { resource, server, network } = await discover(endpoint, config, timeoutMs, options.workspace);
  const usable = (grant: NativeMcpOAuthGrant | null): NativeMcpOAuthGrant => {
    if (!grant || (config.clientId !== undefined && grant.clientId !== config.clientId)) {
      return refuse(`MCP OAuth authorization is required (AUTH_REQUIRED). ${NATIVE_MCP_AUTHORIZE_HINT}`, "AUTH_REQUIRED");
    }
    return grant;
  };
  const due = (grant: NativeMcpOAuthGrant) => grant.expiresAt !== undefined
    && Date.parse(grant.expiresAt) - NATIVE_MCP_OAUTH_REFRESH_MARGIN_MS <= Date.now();
  let grant = usable(await store.load(server.issuer, resource.resource));
  if (due(grant)) {
    // PXA-18: double-checked under the store lock. A peer that refreshed first
    // already advanced the grant, so its result is reused and the rotated-away
    // refresh token is never redeemed twice. The work and its save run to
    // completion even when the caller stops waiting: the authorization server
    // may already have rotated the refresh token.
    const refreshed = store.modify(server.issuer, resource.resource, async current => {
      const latest = usable(current);
      if (!due(latest)) return { result: latest };
      if (!latest.refreshToken) return refuse(`MCP OAuth access token expired (AUTH_REQUIRED). ${NATIVE_MCP_AUTHORIZE_HINT}`, "AUTH_REQUIRED");
      const token = await tokenRequest(server, { grant_type: "refresh_token", refresh_token: latest.refreshToken,
        client_id: latest.clientId, resource: resource.resource }, network, timeoutMs);
      // Refresh tokens rotate for public clients; keep the old one only when none was issued.
      const next: NativeMcpOAuthGrant = { ...latest, accessToken: token.accessToken, scopes: token.scopes ?? latest.scopes,
        ...(token.refreshToken ? { refreshToken: token.refreshToken } : {}), ...(token.expiresAt ? { expiresAt: token.expiresAt } : {}) };
      return { grant: next, result: next };
    }, timeoutMs + REFRESH_LOCK_SLACK_MS);
    grant = await untilAborted(refreshed, options.signal);
  }
  return { accessToken: grant.accessToken, receipt: nativeMcpOAuthReceipt(grant) };
}

/** Stops waiting on abort without cancelling `work`, which keeps its own bounds. */
function untilAborted<T>(work: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return work;
  work.catch(() => {});
  return new Promise<T>((resolve, reject) => {
    const abort = () => reject(new NativeMcpOAuthRefused("MCP OAuth refresh wait was cancelled; a completed refresh is still stored.", "AUTH_REQUIRED"));
    if (signal.aborted) { abort(); return; }
    signal.addEventListener("abort", abort, { once: true });
    work.then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
  });
}

/** authorization §Step-Up Authorization Flow: scope union, at most two re-authorizations, then a permanent failure. */
export async function withNativeMcpOAuthStepUp<T>(options: {
  readonly run: () => Promise<T>;
  readonly requiredScopes: (error: unknown) => readonly string[] | undefined;
  readonly reauthorize: (scopes: readonly string[]) => Promise<void>;
  readonly granted: () => readonly string[];
}): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try { return await options.run(); }
    catch (error) {
      const required = options.requiredScopes(error);
      if (!required?.length || attempt >= NATIVE_MCP_OAUTH_STEP_UPS) throw error;
      await options.reauthorize(union(options.granted(), required));
    }
  }
}
