import { noWayOut, wayOutFailure } from "../../net/networkFailure.js";
import { trustFor } from "../../net/certificates.js";
import { constants, createPublicKey, verify, type JsonWebKeyInput, type KeyObject } from "node:crypto";
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { isIP } from "node:net";
import { isNonPublicAddress } from "../../enforce/egressAllowlist.js";
import { checkWayOut, recordUnchecked, wayOut } from "../../net/outgoing.js";

export interface JwtClaims {
  [key: string]: unknown;
  iss?: string; aud?: string | string[]; exp?: number; nbf?: number; iat?: number; nonce?: string;
}
const MAX_BYTES = 1_048_576;
const ALGS = ["RS256", "PS256", "ES256"] as const;
type Alg = (typeof ALGS)[number];
type ObjectJson = Record<string, unknown>;
const objectJson = (value: unknown): value is ObjectJson => value !== null && typeof value === "object" && !Array.isArray(value);
class OidcRequestError extends Error {}
const terminalCodes = new Set(["invalid_grant", "invalid_refresh_token", "token_expired", "refresh_token_expired",
  "refresh_token_invalidated", "refresh_token_reused", "token_invalidated", "token_reused", "invalid_client"]);

/** Never attach the response, description, or an arbitrary provider string to an identity error. */
export class OAuthRefusal extends OidcRequestError {
  readonly code: string | null;
  constructor(readonly status: number, code: unknown) {
    super("OAuth request failed");
    this.code = typeof code === "string" && terminalCodes.has(code) ? code : null;
  }
}

/** Runtime admission only: loading an older signed identity config must remain possible. */
export function validateOidcUrl(raw: string): URL {
  let url: URL;
  try { url = new URL(raw); } catch { throw new OidcRequestError("OIDC URL invalid"); }
  const authority = raw.match(/^[a-z][a-z0-9+.-]*:\/\/([^/?#]*)/i)?.[1] ?? "";
  if (url.username || url.password || authority.includes("@") || raw.includes("#")) throw new OidcRequestError("OIDC URL credentials or fragment refused");
  const host = url.hostname.replace(/^\[|\]$/g, "");
  const loopback = process.env.AMC_IDENTITY_ALLOW_INSECURE_LOOPBACK === "1"
    && /^https?:\/\/(127\.0\.0\.1|\[::1\])(?::[0-9]+)?(?:[/?]|$)/i.test(raw);
  if (url.protocol !== "https:" && !(url.protocol === "http:" && loopback)) throw new OidcRequestError("OIDC HTTPS required");
  if (isIP(host) && isNonPublicAddress(host) && !loopback) throw new OidcRequestError("OIDC private destination refused");
  return url;
}

/** One bounded, pinned request for discovery, JWKS and the credential-bearing token POST. No redirects. */
export async function oidcFetchJson(raw: string, options: { method?: "GET" | "POST"; form?: URLSearchParams; oauthErrors?: boolean } = {}): Promise<ObjectJson> {
  const signal = AbortSignal.timeout(10_000);
  let onAbort: () => void = () => {};
  const expired = new Promise<never>((_resolve, reject) => {
    onAbort = () => reject(new OidcRequestError("OIDC request timed out"));
    signal.addEventListener("abort", onAbort, { once: true });
  });
  try {
    const work = async (): Promise<ObjectJson> => {
      const url = validateOidcUrl(raw);
      const host = url.hostname.replace(/^\[|\]$/g, "");
      const loopback = process.env.AMC_IDENTITY_ALLOW_INSECURE_LOOPBACK === "1"
        && /^https?:\/\/(127\.0\.0\.1|\[::1\])(?::[0-9]+)?(?:[/?]|$)/i.test(raw);
      const port = url.port || (url.protocol === "https:" ? 443 : 80), check = await checkWayOut(host, port, { allowHosts: [host] });
      if (signal.aborted) throw new OidcRequestError("OIDC request timed out");
      if (check.unresolved === true) throw new OidcRequestError("OIDC request failed");
      if (!check.decision.allowed || check.addresses.some(address => !isIP(address) || (!loopback && isNonPublicAddress(address)))) {
        throw new OidcRequestError("OIDC private destination refused");
      }
      const body = options.form?.toString();
      trustFor(raw);
      recordUnchecked(check, host, port);
      const send = url.protocol === "https:" ? httpsRequest : httpRequest;
      return new Promise<ObjectJson>((resolve, reject) => {
        const req = send(url, { method: options.method ?? "GET", signal, ...wayOut(url.protocol, { ...check, addresses: check.addresses.slice(0, 1) }),
          headers: { accept: "application/json", ...(body === undefined ? {} : {
            "content-type": "application/x-www-form-urlencoded", "content-length": String(Buffer.byteLength(body)) }) } }, response => {
          const status = response.statusCode ?? 0;
          if (status < 200 || (status >= 300 && (!options.oauthErrors || status < 400))) {
            response.destroy();
            reject(new OidcRequestError(status >= 300 && status < 400 ? "OIDC redirect refused" : "OIDC endpoint request failed"));
            return;
          }
          const read = async () => {
            let bytes = 0;
            const chunks: Buffer[] = [];
            for await (const chunk of response as AsyncIterable<Buffer>) {
              bytes += chunk.byteLength;
              if (bytes > MAX_BYTES) throw new OidcRequestError("OIDC response too large");
              chunks.push(chunk);
            }
            let parsed: unknown;
            try { parsed = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks))); }
            catch { throw new OidcRequestError("OIDC response invalid"); }
            if (!objectJson(parsed)) throw new OidcRequestError("OIDC response invalid");
            return parsed;
          };
          read().then(value => {
            if (status < 400) resolve(value);
            else reject(new OAuthRefusal(status, objectJson(value.error) ? value.error.code : value.error));
          }, err => reject(status >= 400 ? new OAuthRefusal(status, null) : err));
        });
        req.once("error", reject);
        req.end(body);
      });
    };
    return await Promise.race([work(), expired]);
  } catch (error) {
    if (error instanceof OidcRequestError) throw error;
    try { wayOutFailure(raw)(error); } catch (told) { if (noWayOut(told) !== null) throw told; } // a proxy or a certificate, in AMC's own words
    throw new OidcRequestError("OIDC request failed");
  } finally { signal.removeEventListener("abort", onAbort); }
}

interface JwksEntry {
  keys?: ObjectJson[]; expiresTs: number; refreshAfterTs: number; inFlight?: Promise<ObjectJson[]>;
}
const jwksCache = new Map<string, JwksEntry>();

async function fetchJwks(uri: string, refresh = false): Promise<ObjectJson[]> {
  validateOidcUrl(uri);
  const now = Date.now();
  const entry = jwksCache.get(uri) ?? { expiresTs: 0, refreshAfterTs: 0 };
  if (entry.inFlight) return entry.inFlight;
  if (!refresh && entry.keys && entry.expiresTs > now) return entry.keys;
  if (refresh && entry.refreshAfterTs > now) return entry.keys ?? [];
  if (refresh) entry.refreshAfterTs = now + 60_000;
  const request = async (): Promise<ObjectJson[]> => {
    try {
      const parsed = await oidcFetchJson(uri);
      if (!Array.isArray(parsed.keys) || parsed.keys.length === 0 || !parsed.keys.every(objectJson)) throw new Error("invalid JWKS");
      entry.keys = parsed.keys;
      entry.expiresTs = Date.now() + 5 * 60_000;
      return entry.keys;
    } catch {
      if (entry.keys) return entry.keys; // Retain last good keys; a missing kid still cannot select one.
      throw new OidcRequestError("OIDC signing keys unavailable");
    } finally { entry.inFlight = undefined; }
  };
  entry.inFlight = request();
  jwksCache.set(uri, entry);
  return entry.inFlight;
}

function fromBase64Url(value: string): Buffer {
  if (!/^[A-Za-z0-9_-]+$/.test(value) || value.length % 4 === 1) throw new Error("invalid base64url");
  const decoded = Buffer.from(value, "base64url");
  if (decoded.toString("base64url") !== value) throw new Error("invalid base64url");
  return decoded;
}

function compatibleKey(jwk: ObjectJson, alg: Alg): KeyObject | null {
  try {
    if ((jwk.use !== undefined && jwk.use !== "sig") || (jwk.alg !== undefined && jwk.alg !== alg)
      || (jwk.kid !== undefined && (typeof jwk.kid !== "string" || !jwk.kid)) || jwk.d !== undefined) return null;
    if (jwk.key_ops !== undefined && (!Array.isArray(jwk.key_ops) || jwk.key_ops.length !== 1 || jwk.key_ops[0] !== "verify")) return null;
    if (alg === "ES256") {
      if (jwk.kty !== "EC" || jwk.crv !== "P-256" || typeof jwk.x !== "string" || typeof jwk.y !== "string"
        || fromBase64Url(jwk.x).length !== 32 || fromBase64Url(jwk.y).length !== 32) return null;
    } else if (jwk.kty !== "RSA" || typeof jwk.n !== "string" || typeof jwk.e !== "string") return null;
    else { fromBase64Url(jwk.n); fromBase64Url(jwk.e); }
    const key = createPublicKey({ key: jwk as JsonWebKeyInput["key"], format: "jwk" });
    if (alg !== "ES256" && (key.asymmetricKeyType !== "rsa" || (key.asymmetricKeyDetails?.modulusLength ?? 0) < 2048)) return null;
    if (alg === "ES256" && key.asymmetricKeyType !== "ec") return null;
    return key;
  } catch { return null; }
}

type KeyLoader = (kid: string | undefined) => Promise<ObjectJson[]>;

/** Parse a compact JWS and check its signature against exactly one compatible key; no claim is checked here. */
async function verifiedJwtClaims(token: string, loadKeys: KeyLoader, signatureError: string): Promise<{ ok: true; claims: ObjectJson } | { ok: false; error: string }> {
  const fail = (error: string): { ok: false; error: string } => ({ ok: false, error });
  if (typeof token !== "string" || token.length > MAX_BYTES) return fail("invalid jwt format");
  const parts = token.split(".");
  if (parts.length !== 3 || parts.some(part => !part)) return fail("invalid jwt format");
  const [headerPart, payloadPart, signaturePart] = parts as [string, string, string];
  const decoder = new TextDecoder("utf-8", { fatal: true });
  const header: unknown = JSON.parse(decoder.decode(fromBase64Url(headerPart)));
  const claims: unknown = JSON.parse(decoder.decode(fromBase64Url(payloadPart)));
  if (!objectJson(header) || !objectJson(claims) || Object.hasOwn(header, "crit")) return fail("invalid jwt format");
  if (typeof header.alg !== "string" || !(ALGS as readonly string[]).includes(header.alg)) return fail("unsupported jwt alg");
  if (header.kid !== undefined && (typeof header.kid !== "string" || !header.kid)) return fail("invalid jwt kid");
  const alg = header.alg as Alg;
  const signature = fromBase64Url(signaturePart);
  const keys = await loadKeys(header.kid);
  const candidates = keys.flatMap(jwk => {
    if (header.kid !== undefined && jwk.kid !== header.kid) return [];
    const key = compatibleKey(jwk, alg);
    return key ? [key] : [];
  });
  if (candidates.length !== 1) return fail("no matching jwk");
  const key = candidates[0]!;
  const options = alg === "PS256" ? { key, padding: constants.RSA_PKCS1_PSS_PADDING, saltLength: constants.RSA_PSS_SALTLEN_DIGEST }
    : alg === "ES256" ? { key, dsaEncoding: "ieee-p1363" as const } : key;
  if (!verify("sha256", Buffer.from(`${headerPart}.${payloadPart}`), options, signature)) return fail(signatureError);
  return { ok: true, claims };
}

/** The bounded clock skew in seconds and "now" in seconds, or null when either input is not finite. */
function jwtClock(clockSkewSeconds: number | undefined, nowMs: number | undefined): { skew: number; now: number } | null {
  const requestedSkew = clockSkewSeconds ?? 120, at = nowMs ?? Date.now();
  if (!Number.isFinite(requestedSkew) || !Number.isFinite(at)) return null;
  return { skew: Math.min(300, Math.max(0, requestedSkew)), now: at / 1000 };
}

export async function verifyJwtIdToken(params: {
  token: string; issuer: string; audience: string; jwksUri: string; nonce: string; clockSkewSeconds?: number; nowMs?: number;
}): Promise<{ ok: true; claims: JwtClaims } | { ok: false; error: string }> {
  const fail = (error: string): { ok: false; error: string } => ({ ok: false, error });
  try {
    validateOidcUrl(params.issuer);
    const verified = await verifiedJwtClaims(params.token, async (kid) => {
      const keys = await fetchJwks(params.jwksUri);
      return typeof kid === "string" && !keys.some(key => key.kid === kid) ? fetchJwks(params.jwksUri, true) : keys;
    }, "id_token signature invalid");
    if (!verified.ok) return verified;
    const claims = verified.claims;
    const clock = jwtClock(params.clockSkewSeconds, params.nowMs);
    if (clock === null) return fail("invalid jwt time");
    const { skew, now } = clock;
    if (typeof claims.exp !== "number" || !Number.isFinite(claims.exp)) return fail("id_token missing exp");
    if (typeof claims.iat !== "number" || !Number.isFinite(claims.iat)) return fail("id_token missing iat");
    if (now >= claims.exp + skew) return fail("id_token expired");
    if (claims.iat > now + skew || claims.iat < now - 600 - skew) return fail("id_token iat invalid");
    if (claims.nbf !== undefined && (typeof claims.nbf !== "number" || !Number.isFinite(claims.nbf) || claims.nbf > now + skew)) return fail("id_token not yet valid");
    if (claims.iss !== params.issuer) return fail("issuer mismatch");
    const audiences = typeof claims.aud === "string" ? [claims.aud] : claims.aud;
    if (!Array.isArray(audiences) || audiences.length === 0 || audiences.some(aud => typeof aud !== "string" || !aud)
      || !params.audience || !audiences.includes(params.audience)) return fail("audience mismatch");
    if ((claims.azp !== undefined || audiences.length > 1) && claims.azp !== params.audience) return fail("authorized party mismatch");
    if (typeof claims.sub !== "string" || !claims.sub) return fail("id_token missing subject");
    if (typeof params.nonce !== "string" || !params.nonce || claims.nonce !== params.nonce) return fail("nonce mismatch");
    return { ok: true, claims: claims as JwtClaims };
  } catch { return fail("id_token verification failed"); }
}

/**
 * A workload token (P2-25: JWT-SVID or a cloud agent token) checked with the same parser, algorithms and key rules as
 * the ID token: a signature from exactly one key of a PINNED key set (inline in signed config, or the pinned issuer's
 * JWKS URI), a required `exp`, `nbf` when present, the expected audience and, when given, the issuer. No nonce and no
 * `iat` window: workload tokens are not login responses.
 */
export async function verifyWorkloadJwt(params: {
  token: string; audience: string; issuer: string | null; keys: { readonly inline: readonly ObjectJson[] } | { readonly jwksUri: string };
  clockSkewSeconds?: number; nowMs?: number;
}): Promise<{ ok: true; claims: JwtClaims } | { ok: false; error: string }> {
  const fail = (error: string): { ok: false; error: string } => ({ ok: false, error });
  try {
    const source = params.keys;
    const verified = await verifiedJwtClaims(params.token, async () => "inline" in source ? [...source.inline] : fetchJwks(source.jwksUri),
      "jwt signature invalid");
    if (!verified.ok) return verified;
    const claims = verified.claims, clock = jwtClock(params.clockSkewSeconds, params.nowMs);
    if (clock === null) return fail("invalid jwt time");
    if (typeof claims.exp !== "number" || !Number.isFinite(claims.exp)) return fail("jwt missing exp");
    if (clock.now >= claims.exp + clock.skew) return fail("jwt expired");
    if (claims.nbf !== undefined && (typeof claims.nbf !== "number" || !Number.isFinite(claims.nbf) || claims.nbf > clock.now + clock.skew)) return fail("jwt not yet valid");
    if (params.issuer !== null && claims.iss !== params.issuer) return fail("issuer mismatch");
    const audiences = typeof claims.aud === "string" ? [claims.aud] : claims.aud;
    if (!Array.isArray(audiences) || !params.audience || !audiences.includes(params.audience)) return fail("audience mismatch");
    if (typeof claims.sub !== "string" || !claims.sub) return fail("jwt missing subject");
    return { ok: true, claims: claims as JwtClaims };
  } catch { return fail("jwt verification failed"); }
}

export async function discoverOidcWellKnown(issuer: string): Promise<{
  authorizationEndpoint: string; tokenEndpoint: string; jwksUri: string;
}> {
  validateOidcUrl(issuer);
  const raw = await oidcFetchJson(`${issuer.endsWith("/") ? issuer.slice(0, -1) : issuer}/.well-known/openid-configuration`);
  if (raw.issuer !== issuer) throw new OidcRequestError("OIDC discovery issuer mismatch");
  if (typeof raw.authorization_endpoint !== "string" || typeof raw.token_endpoint !== "string" || typeof raw.jwks_uri !== "string") {
    throw new OidcRequestError("OIDC discovery invalid");
  }
  for (const endpoint of [raw.authorization_endpoint, raw.token_endpoint, raw.jwks_uri]) validateOidcUrl(endpoint);
  return { authorizationEndpoint: raw.authorization_endpoint, tokenEndpoint: raw.token_endpoint, jwksUri: raw.jwks_uri };
}
