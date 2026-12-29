import type { IncomingMessage } from "node:http";
import type { StudioApiAuthContext } from "./apiDelegation.js";
import { authenticateUser, sessionFromRequest, signInFrom } from "../auth/authApi.js";
import type { UserRole } from "../auth/roles.js";
import type { LinkPhone } from "../auth/secondStep.js";
import { sha256Hex } from "../utils/hash.js";
import { ipAllowedByCidrs, LOOPBACK_CIDRS, requestUsesHttps } from "./clientAddress.js";
import type { SigningThrottle } from "./loginThrottle.js";

export interface SigningRequest {
  req: IncomingMessage;
  workspace: string;
  clientIp: string;
  trustForwarded: boolean;
  signingThrottle: SigningThrottle;
  /** Starts linking a phone in this browser (src/auth/secondStep.ts). */
  linkPhone?: LinkPhone;
  auth: Pick<StudioApiAuthContext, "isAdmin" | "agentId" | "userId" | "sessionAuthSource">;
}

export type Signer = { userId: string; username: string; roles: UserRole[]; sessionToken: string; sessionIssuedTs: number };

/** The signed-in workspace user behind this request, from the session cookie itself; null for the admin token, an agent or a router session. */
export function sessionSigner(ctx: SigningRequest): Signer | null {
  const { auth } = ctx;
  if (auth.isAdmin || auth.agentId !== null || auth.sessionAuthSource !== "LOCAL_USER" || !auth.userId) return null;
  const session = sessionFromRequest({ workspace: ctx.workspace, req: ctx.req });
  const token = signInFrom(ctx.workspace, ctx.req.headers.cookie);
  if (!session.ok || session.payload === null || session.authSource !== "LOCAL_USER" || !token || session.payload.userId !== auth.userId) return null;
  return { userId: session.payload.userId, username: session.payload.username, roles: [...session.payload.roles] as UserRole[], sessionToken: token,
    sessionIssuedTs: session.payload.issuedTs };
}

/** A password crosses the wire only on loopback at both ends, or over TLS (directly or from a trusted proxy). */
export function transportRefusal(ctx: Pick<SigningRequest, "req" | "clientIp" | "trustForwarded">): string | null {
  const local = (ctx.req.socket.localAddress ?? "").replace(/^::ffff:/, "");
  if (ipAllowedByCidrs(local, LOOPBACK_CIDRS) && ipAllowedByCidrs(ctx.clientIp, LOOPBACK_CIDRS)) return null;
  return requestUsesHttps(ctx.req, ctx.trustForwarded) ? null
    : "Signing from a LAN address needs TLS: serve Studio behind an HTTPS proxy, or sign from this machine. Nothing was signed.";
}

type PasswordCheck = { gate: Extract<ReturnType<SigningThrottle["check"]>, { allowed: false }> }
  | { result: ReturnType<typeof authenticateUser>; attempt: number }
  | { failedAttempts: number; roles: readonly UserRole[] };

/** The same per-session and per-account limits protect both password prompts. */
export function checkStudioPassword(ctx: Pick<SigningRequest, "workspace" | "signingThrottle">, signer: Signer, password: string, requestId: string): PasswordCheck {
  const session = sha256Hex(signer.sessionToken);
  const gate = ctx.signingThrottle.check(signer.userId, session);
  if (!gate.allowed) return { gate };
  const result = authenticateUser({ workspace: ctx.workspace, username: signer.username, password });
  if (!result.ok || result.user?.userId !== signer.userId)
    return { result, attempt: ctx.signingThrottle.fail(signer.userId, session, requestId) };
  return { failedAttempts: ctx.signingThrottle.succeed(signer.userId, session, requestId), roles: result.user.roles };
}
