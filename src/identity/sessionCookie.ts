import { parseCookieHeader } from "../auth/sessionTokens.js";
import type { IdentityConfig } from "./identityConfig.js";

export const OIDC_CORRELATION_COOKIE_NAME = "amc_oidc_state";

function identityCookieName(config: IdentityConfig): string {
  return config.identity.session.cookieName;
}

export function oidcCorrelationCookiePath(providerId: string): string {
  return `/host/api/auth/oidc/${encodeURIComponent(providerId)}/callback`;
}

export function setOidcCorrelationCookie(params: {
  res: { setHeader: (name: string, value: string) => void };
  config: IdentityConfig;
  providerId: string;
  token: string;
  maxAgeSeconds?: number;
  secure?: boolean;
}): void {
  const secure = params.secure || params.config.identity.session.cookieSecure ? "; Secure" : "";
  const maxAge = Math.max(60, params.maxAgeSeconds ?? 600);
  params.res.setHeader(
    "set-cookie",
    `${OIDC_CORRELATION_COOKIE_NAME}=${encodeURIComponent(params.token)}; HttpOnly; SameSite=Lax; Path=${oidcCorrelationCookiePath(
      params.providerId
    )}; Max-Age=${maxAge}${secure}`
  );
}

export function clearOidcCorrelationCookie(params: {
  res: { setHeader: (name: string, value: string) => void };
  config: IdentityConfig;
  providerId: string;
  secure?: boolean;
}): void {
  const secure = params.secure || params.config.identity.session.cookieSecure ? "; Secure" : "";
  params.res.setHeader(
    "set-cookie",
    `${OIDC_CORRELATION_COOKIE_NAME}=; HttpOnly; SameSite=Lax; Path=${oidcCorrelationCookiePath(
      params.providerId
    )}; Max-Age=0${secure}`
  );
}

export function oidcCorrelationTokenFromCookie(rawCookie: string | undefined): string | null {
  try {
    return parseCookieHeader(rawCookie, OIDC_CORRELATION_COOKIE_NAME);
  } catch {
    return null;
  }
}

export function setIdentitySessionCookie(params: {
  res: { setHeader: (name: string, value: string) => void };
  config: IdentityConfig;
  token: string;
  maxAgeSeconds: number;
}): void {
  const secure = params.config.identity.session.cookieSecure ? "; Secure" : "";
  const sameSite = params.config.identity.session.cookieSameSite;
  const cookie = `${identityCookieName(params.config)}=${encodeURIComponent(params.token)}; HttpOnly; SameSite=${sameSite}; Path=${
    params.config.identity.session.cookiePath
  }; Max-Age=${Math.max(60, params.maxAgeSeconds)}${secure}`;
  params.res.setHeader("set-cookie", cookie);
}

export function clearIdentitySessionCookie(params: {
  res: { setHeader: (name: string, value: string) => void };
  config: IdentityConfig;
}): void {
  const secure = params.config.identity.session.cookieSecure ? "; Secure" : "";
  const sameSite = params.config.identity.session.cookieSameSite;
  params.res.setHeader(
    "set-cookie",
    `${identityCookieName(params.config)}=; HttpOnly; SameSite=${sameSite}; Path=${params.config.identity.session.cookiePath}; Max-Age=0${secure}`
  );
}

export function identitySessionTokenFromCookie(rawCookie: string | undefined, config: IdentityConfig): string | null {
  return parseCookieHeader(rawCookie, identityCookieName(config));
}
