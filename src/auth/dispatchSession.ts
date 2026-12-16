import type { IncomingMessage } from "node:http";
import { credentialSignersStillCurrent, currentCredentialSigners } from "../keys/purposeCredentialSignature.js";
import { activeUserRecord, forEachSessionRecord, localSessionAssurance, sessionFromRequest } from "./authApi.js";
import { parseCookieHeader, type SessionPayload } from "./sessionTokens.js";
import { canonicalize } from "../utils/json.js";
import { sha256Hex } from "../utils/hash.js";

/** Kept in the signed, private task. The worker never receives a cookie, nonce, session ID or reusable login. */
export interface DispatchSession {
  readonly digest: string;
  readonly signerIds?: string[];
  readonly ownerGeneration?: string;
}

type Account = Pick<SessionPayload, "userId" | "username" | "roles" | "issuedTs" | "expiresTs" | "passwordChangedTs" | "ownerGeneration">;
function fingerprint(requestId: string, tokenHash: string, user: Account, signerIds: string[]) {
  return sha256Hex(canonicalize(["amc/local-owner-dispatch/v2", requestId, signerIds, tokenHash, user.userId, user.username,
    [...user.roles].sort(), user.issuedTs, user.expiresTs, user.passwordChangedTs ?? null, user.ownerGeneration ?? null]));
}

export function bindDispatchSession(workspace: string, req: IncomingMessage, creator: string, requestId: string): DispatchSession | undefined {
  const token = parseCookieHeader(req.headers.cookie, "amc_session");
  const { ok, authSource, payload } = sessionFromRequest({ workspace, req });
  if (!ok || !payload || !token || authSource !== "LOCAL_USER" || payload.scope || payload.parentSession ||
    !payload.roles.includes("OWNER") || creator !== "LOCAL_USER:" + payload.userId ||
    (payload.authentication !== "operator" && payload.authentication !== "totp")) return;
  const [body, signature] = token.split(".");
  if (!body || !signature) return;
  const signerIds = currentCredentialSigners(workspace, "session", Buffer.from(body, "base64url"), Buffer.from(signature, "base64url"));
  if (!signerIds.length) return;
  return { digest: fingerprint(requestId, sha256Hex(token), payload, signerIds), signerIds,
    ...(payload.ownerGeneration ? { ownerGeneration: payload.ownerGeneration } : {}) };
}

/** Recheck the exact sign-in after model startup. Another valid sign-in by the same person cannot substitute for it. */
export function dispatchSessionActive(workspace: string, creator: string, requestId: string, session: DispatchSession): boolean {
  try {
    const { signerIds } = session;
    if (!creator.startsWith("LOCAL_USER:") || !signerIds || !credentialSignersStillCurrent(workspace, "session", signerIds)) return false;
    const user = activeUserRecord(workspace, creator.slice("LOCAL_USER:".length));
    if (!user?.roles.includes("OWNER") || !localSessionAssurance(workspace, { userId: user.userId, username: user.username,
      roles: user.roles, authentication: session.ownerGeneration ? "totp" : "operator", ownerGeneration: session.ownerGeneration })) return false;
    let live = false;
    forEachSessionRecord(workspace, (_, row) => {
      if (row.authSource !== "LOCAL_USER" || row.userId !== user.userId || row.username !== user.username ||
          !row.tokenSha256 || row.revoked !== false || row.expiresTs <= Date.now() ||
          [...row.roles].sort().join("\n") !== [...user.roles].sort().join("\n")) return;
      if (fingerprint(requestId, row.tokenSha256, { ...row, passwordChangedTs: user.passwordChangedTs,
        ownerGeneration: session.ownerGeneration }, signerIds) === session.digest) live = true;
    });
    return live;
  } catch { return false; }
}
