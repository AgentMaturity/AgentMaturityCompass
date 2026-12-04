import { sha256Hex } from "../utils/hash.js";
import {
  findHostUserById,
  rolesForUserIdInWorkspace,
} from "../workspaces/hostDb.js";
import { readVerifiedIdentityConfig } from "./identityConfig.js";
import { hostVaultPublicKeyPem } from "./hostVault.js";
import { resolveIdentitySession } from "./sessionStore.js";

export type HostedTraceIdentity = (
  cookie: string | undefined,
  userId: string,
  username: string
) => string | null;

export function hostedTraceAuthority(hostDir: string) {
  return sha256Hex(
    Buffer.from(hostVaultPublicKeyPem(hostDir, "auditor"), "utf8")
  );
}
export function currentHostedTraceMember(
  hostDir: string,
  workspaceId: string,
  userId: string
) {
  const user = findHostUserById(hostDir, userId);
  if (!user || user.disabled || userId === "local-demo") return null;
  const roles = rolesForUserIdInWorkspace({ hostDir, workspaceId, userId });
  return roles.some((r) =>
    ["VIEWER", "AUDITOR", "OPERATOR", "OWNER"].includes(r)
  )
    ? user
    : null;
}

/** A workspace token and its corresponding live host identity cookie are both required.
 * Browsers send the longer workspace path first when both cookies use the default amc_session name. */
export function hostedTraceIdentity(
  hostDir: string,
  workspaceId: string
): HostedTraceIdentity {
  return (cookie, userId, username) => {
    if (!cookie) return null;
    const config = readVerifiedIdentityConfig(hostDir);
    if (!config) return null;
    const key = config.identity.session.cookieName + "=";
    const candidates = cookie
      .split(";")
      .map((c) => c.trim())
      .filter((c) => c.startsWith(key));
    if (!candidates.length || candidates.length > 2) return null;
    const member = currentHostedTraceMember(hostDir, workspaceId, userId);
    if (!member || member.username !== username) return null;
    for (const candidate of candidates) {
      let token: string;
      try {
        token = decodeURIComponent(candidate.slice(key.length));
      } catch {
        return null;
      }
      const session = resolveIdentitySession({ hostDir, token }).session;
      if (
        session &&
        session.user.userId === userId &&
        session.user.username === username
      )
        return hostedTraceAuthority(hostDir);
    }
    return null;
  };
}
