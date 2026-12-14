import {
  authenticateHostUser,
  listAccessibleWorkspaces,
  listHostUsers
} from "../workspaces/hostDb.js";
import type { IdentityConfig } from "./identityConfig.js";
import { hostSessionLink } from "../workspaces/hostSessionLink.js";
import { hostProof, type HostProof } from "../workspaces/hostOwner.js";
import { resolveIdentitySession, revokeIdentitySession } from "./sessionStore.js";
import { clearIdentitySessionCookie, identitySessionTokenFromCookie, setIdentitySessionCookie } from "./sessionCookie.js";

/** Verifies only the password. hostLogin must finish any owner challenge before minting a session. */
export function localPasswordLogin(params: {
  hostDir: string;
  config: IdentityConfig;
  username: string;
  password: string;
}): {
  ok: boolean;
  status: number;
  error?: string;
  user?: { userId: string; username: string; isHostAdmin: boolean };
} {
  if (!params.config.identity.localAuth.enabled || !params.config.identity.localAuth.passwordLoginEnabled) {
    return {
      ok: false,
      status: 403,
      error: "local password login disabled by identity policy"
    };
  }
  const auth = authenticateHostUser({
    hostDir: params.hostDir,
    username: params.username,
    password: params.password
  });
  if (!auth.ok || !auth.user) {
    return {
      ok: false,
      status: 401,
      error: auth.error ?? "invalid credentials"
    };
  }
  return {
    ok: true,
    status: 200,
    user: {
      userId: auth.user.userId,
      username: auth.user.username,
      isHostAdmin: auth.user.isHostAdmin
    }
  };
}

export function resolveIdentityRequestContext(params: {
  hostDir: string;
  config: IdentityConfig;
  cookieHeader: string | undefined;
}): {
  ok: boolean;
  status: number;
  error?: string;
  user?: {
    userId: string;
    username: string;
    isHostAdmin: boolean;
    csrfToken: string;
    proof: HostProof;
  };
} {
  const token = identitySessionTokenFromCookie(params.cookieHeader, params.config);
  const session = resolveIdentitySession({
    hostDir: params.hostDir,
    token
  });
  if (!session.ok || !session.session) {
    return { ok: false, status: 401, error: session.error ?? "unauthorized" };
  }
  return {
    ok: true,
    status: 200,
    user: {
      userId: session.session.user.userId,
      username: session.session.user.username,
      isHostAdmin: session.session.user.isHostAdmin,
      proof: {
        ...(session.session.payload.authType === "LOCAL" ? hostProof(session.session.payload.ownerGeneration) : { authentication: "federated" as const }),
        parentSession: hostSessionLink(session.session.payload)
      },
      csrfToken: session.session.csrfToken
    }
  };
}

export function logoutIdentitySession(params: {
  hostDir: string;
  config: IdentityConfig;
  cookieHeader: string | undefined;
  clearCookie: () => void;
}): void {
  const token = identitySessionTokenFromCookie(params.cookieHeader, params.config);
  const session = resolveIdentitySession({
    hostDir: params.hostDir,
    token
  });
  if (session.ok && session.session) {
    revokeIdentitySession(params.hostDir, session.session.payload.sessionId);
  }
  params.clearCookie();
}

export function hostPortfolioForUser(params: {
  hostDir: string;
  username: string;
}): {
  workspaces: ReturnType<typeof listAccessibleWorkspaces>;
  usersCount: number;
} {
  return {
    workspaces: listAccessibleWorkspaces(params.hostDir, params.username),
    usersCount: listHostUsers(params.hostDir).length
  };
}

export function setIdentityCookieHeader(params: {
  config: IdentityConfig;
  setHeader: (name: string, value: string) => void;
  token: string;
  maxAgeSeconds: number;
}): void {
  setIdentitySessionCookie({
    config: params.config,
    token: params.token,
    maxAgeSeconds: params.maxAgeSeconds,
    res: { setHeader: params.setHeader }
  });
}

export function clearIdentityCookieHeader(params: {
  config: IdentityConfig;
  setHeader: (name: string, value: string) => void;
}): void {
  clearIdentitySessionCookie({
    config: params.config,
    res: { setHeader: params.setHeader }
  });
}
