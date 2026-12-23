import { join } from "node:path";
import { createHmac } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { parseCookieHeader } from "../auth/sessionTokens.js";
import { activeUserRecord, authenticateUser, clearSessionCookie, createPasswordSession, listVerifiedUsers, pendingBrowserLoginIsCurrent, setSessionCookie,
  verifyTrackedSessionToken, type LoginRehashOutcome } from "../auth/authApi.js";
import { normalizeUsername, type UserRecord } from "../auth/userSchema.js";
import { nameForRecord } from "../auth/passwordRecoveryWords.js";
import { checkOwnerCode, factorConfigured, LinkedPhoneMissingError } from "../auth/ownerFactor.js";
import { ownerChecks, type CodeInput } from "../auth/ownerChallenge.js";
import { sha256Hex } from "../utils/hash.js";
import { secretEquals } from "../utils/secretEquals.js";
import { createLoginThrottle, admitLoginAttempt } from "./loginThrottle.js";
import { recordRecoveryLogin } from "./catalogRecovery.js";
import { writeStudioAuditEventAsync } from "./studioAudit.js";
import { publishWithRetirement, SignInActivationFailed, SignInChanged, SignInRestoreFailed } from "../auth/sessionRecords.js";

function previousBrowserSignIn(workspace: string, cookies?: string): string | null {
  if (!cookies) return null;
  const entries = cookies.split(";").filter(row => row.split("=", 1)[0]?.trim() === "amc_session");
  if (!entries.length) return null;
  const token = parseCookieHeader(cookies, "amc_session");
  if (entries.length !== 1 || !token) throw new SignInChanged();
  const current = verifyTrackedSessionToken({ workspace, token, acceptScope: "this_computer" });
  if (current.payload?.scope === "this_computer") return null;
  if (current.error === "session expired" || current.error === "session revoked") return null;
  if (!current.ok) throw new SignInChanged();
  return token;
}

type Identity = Pick<UserRecord, "userId" | "username" | "passwordChangedTs"> & { rehash?: LoginRehashOutcome; previousDigest: string | null };
type Input = CodeInput & { username?: unknown; password?: unknown; deviceProof?: unknown };
const local = new Set(["::1", "127.0.0.1", "::ffff:127.0.0.1"]);

export function studioPasswordLogin(workspace: string, recoveryHead: string | null = null) {
  const recordLogin = recoveryHead === null ? writeStudioAuditEventAsync : recordRecoveryLogin.bind(null, recoveryHead);
  const throttle = createLoginThrottle({ directory: join(workspace, ".amc") });
  const pending = ownerChecks<Identity>();
  const handle = async (req: IncomingMessage, res: ServerResponse, check: boolean, data: Input, secure: boolean,
    clientIp: string, addressTrusted: boolean, bootstrap: string, send: (status: number, body: unknown) => void) => {
    let previous: string | null;
    try { previous = previousBrowserSignIn(workspace, req.headers.cookie); }
    catch {
      clearSessionCookie(res, "/", secure);
      return send(400, { error: "The previous sign-in could not be verified. Sign in again." });
    }
    const previousDigest = previous === null ? null : sha256Hex(previous);
    const prior = check ? pending.identity(req) : undefined;
    const username = check ? prior?.username ?? "" : typeof data.username === "string" ? data.username : "";
    const password = !check && typeof data.password === "string" ? data.password : "";
    const refused = () => send(401, { error: check ? "Code refused or sign-in expired." : "invalid credentials" });
    if (check && !prior) return req.method === "GET" ? send(200, {}) : refused();
    // A challenge opened in another tab must not supersede a newer login or
    // consume the original owner's one-time code after the browser changed.
    if (prior && prior.previousDigest !== previousDigest) {
      pending.clear(req);
      if (req.method === "GET") return send(200, {});
      await recordLogin({ workspace, auditType: "HUMAN_LOGIN_FAILED", severity: "MEDIUM",
        payload: { username, reason: "browser sign-in changed before the second factor" } });
      return refused();
    }
    if (!username || (!check && !password)) return send(400, { error: "username and password are required" });
    if (check && req.method === "GET") return send(200, pending.view(req));
    const named = nameForRecord(username, () => listVerifiedUsers(workspace).users.some(one => one.username.toLowerCase() === normalizeUsername(username).toLowerCase()));
    if (!await admitLoginAttempt(throttle, { username, clientIp, addressTrusted,
      refuse: (retryAfter, error) => { res.setHeader("retry-after", String(retryAfter)); send(429, { error }); },
      audit: () => recordLogin({ workspace, auditType: "HUMAN_LOGIN_THROTTLED", severity: "MEDIUM", payload: { username: named, clientIp } }) })) return;
    const fail = async (reason: string) => {
      throttle.fail(username, clientIp, addressTrusted);
      await recordLogin({ workspace, auditType: "HUMAN_LOGIN_FAILED", severity: "MEDIUM", payload: { username: named, reason } });
      refused();
    };
    let user: UserRecord, rehash: LoginRehashOutcome | undefined, ownerGeneration: string | undefined;
    let method = "password";
    if (prior) {
      const current = activeUserRecord(workspace, prior.userId);
      if (!current || current.username !== username || current.passwordChangedTs !== prior.passwordChangedTs || !current.roles.includes("OWNER")) {
        pending.clear(req);
        return fail("account changed during sign-in");
      }
      const proof = pending.finish(req, data);
      if (!proof) return fail("second factor refused");
      if (!proof.generation) {
        await recordLogin({ workspace, auditType: proof.method === "recovery" ? "OWNER_RECOVERY_STARTED" : "OWNER_PAIRING_STARTED",
          severity: "MEDIUM", payload: { userId: current.userId, username } });
        return send(202, { check: true });
      }
      ownerGeneration = proof.generation;
      method = proof.method;
      user = current;
      rehash = prior.rehash;
    } else {
      const auth = authenticateUser({ workspace, username, password });
      if (!auth.ok || !auth.user) return fail(auth.error ?? "invalid credentials");
      user = auth.user;
      rehash = auth.rehash;
      if (user.roles.includes("OWNER")) {
        const account = { kind: "workspace" as const, root: workspace, userId: user.userId, username: user.username };
        let linked: boolean;
        try { linked = factorConfigured(account); }
        catch (error) {
          if (!(error instanceof LinkedPhoneMissingError)) throw error;
          await recordLogin({ workspace, auditType: "HUMAN_LOGIN_FAILED", severity: "MEDIUM", payload: { username, reason: "the file about the linked phone is missing" } });
          return send(409, { error: error.message });
        }
        if (typeof data.oneTimeCode === "string" && linked) {
          ownerGeneration = checkOwnerCode(account, data.oneTimeCode) ?? undefined;
          if (!ownerGeneration) return fail("second factor refused");
          method = "authenticator";
        } else {
          // Local Studio can pair the owner it just created without disclosing the bootstrap credential.
          const device = Boolean(bootstrap && local.has(req.socket.remoteAddress ?? "") && !req.headers.origin &&
            !Object.keys(req.headers).some(key => key === "forwarded" || key.startsWith("x-forwarded-")) &&
            secretEquals(data.deviceProof, createHmac("sha256", bootstrap).update(JSON.stringify(["amc-device-enrollment/v1", username, password])).digest("hex")));
          pending.start(req, res, secure, account, { username: user.username, userId: user.userId, passwordChangedTs: user.passwordChangedTs, rehash, previousDigest }, data, device);
          return send(202, { check: true });
        }
      }
    }
    if (!prior) pending.clear(req);
    const session = await createPasswordSession({ workspace, user, ownerGeneration, waitForAudit: true });
    const maxAgeSec = Math.max(60, Math.floor((session.payload.expiresTs - Date.now()) / 1000));
    const assertCurrent = (priorToken?: string | null) => {
      if (res.destroyed || res.headersSent || req.aborted) throw new SignInChanged();
      if (priorToken && !verifyTrackedSessionToken({ workspace, token: priorToken }).ok) throw new SignInChanged();
      if (!pendingBrowserLoginIsCurrent({ workspace, token: session.token })) throw new SignInChanged();
    };
    try {
      await recordLogin({ workspace, auditType: "HUMAN_LOGIN_SUCCESS", severity: "LOW", payload: {
        userId: user.userId, username: user.username, roles: user.roles, method, stage: "credentials-verified", ...(rehash ? { reason: rehash } : {})
      } }, assertCurrent, publish =>
        publishWithRetirement({ workspace, token: session.token }, previous, assertCurrent, publish, () => throttle.succeed(username, clientIp)));
    } catch (error) {
      if (!(error instanceof SignInChanged)) throw error;
      const interrupted = error instanceof SignInActivationFailed;
      await recordLogin({ workspace, auditType: "HUMAN_LOGIN_FAILED", severity: "MEDIUM", payload: {
        username, reason: error instanceof SignInRestoreFailed ? "sign-in failed and previous session could not be restored"
          : interrupted ? "session activation failed after verification" : "sign-in changed before delivery"
      } });
      if (interrupted) return send(503, { error: "Studio could not save the sign-in. Check the workspace and try again." });
      return send(409, { error: "The sign-in changed before it could finish. Sign in again." });
    }
    setSessionCookie(res, session.token, maxAgeSec, "/", secure);
    send(200, { ok: true, user: { userId: user.userId, username: user.username, roles: user.roles } });
  };
  return { handle, clear: pending.clear };
}
