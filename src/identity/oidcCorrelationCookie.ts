import { parseCookieHeader } from "../auth/sessionTokens.js";
import type { IdentityConfig } from "./identityConfig.js";

// The OIDC login correlation cookie. It lives here and not in sessionCookie.ts because that file is held
// byte-for-byte by tests/privateModuleHelperVisibility.test.ts (restoration parity).
const OIDC_CORRELATION_COOKIE_NAME = "amc_oidc_state";

function oidcCorrelationCookiePath(providerId: string): string {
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
