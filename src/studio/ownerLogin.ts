import { join } from "node:path";
import { createHmac } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { clearSignIn, doubledSignIn, giveSignIn, seenFrom } from "../auth/browserSignIn.js";
import { parseCookieHeader, sessionCookie } from "../auth/sessionTokens.js";
import { activeUserRecord, authenticateUser, createPasswordSession, listVerifiedUsers, pendingBrowserLoginIsCurrent, signInFrom, signInRule,
  verifyTrackedSessionToken, type LoginRehashOutcome } from "../auth/authApi.js";
import { factorAccount, phoneLinked, SECOND_STEP_LOST, secondStepOf, type LinkPhone } from "../auth/secondStep.js";
import { needsSecondStep, normalizeUsername, type UserRecord } from "../auth/userSchema.js";
import { nameForRecord } from "../auth/passwordRecoveryWords.js";
import { OWN_PASSWORD_NEEDED } from "../auth/firstPassword.js";
import { checkOwnerCode, factorConfigured } from "../auth/ownerFactor.js";
import { ownerChecks, type CodeInput } from "../auth/ownerChallenge.js";
import { sha256Hex } from "../utils/hash.js";
import { secretEquals } from "../utils/secretEquals.js";
import { createLoginThrottle, admitLoginAttempt } from "./loginThrottle.js";
import { recordRecoveryLogin } from "./catalogRecovery.js";
import { writeStudioAuditEventAsync } from "./studioAudit.js";
import { ownSignInMs } from "../auth/signInTime.js";
import { publishWithRetirement, SignInActivationFailed, SignInChanged, SignInRestoreFailed } from "../auth/sessionRecords.js";

function previousBrowserSignIn(workspace: string, cookies?: string): string | null {
  if (!cookies) return null;
  if (doubledSignIn(workspace, cookies)) throw new SignInChanged();
  const token = signInFrom(workspace, cookies);
  if (!token) {
    if (parseCookieHeader(cookies, sessionCookie(workspace)) !== null) throw new SignInChanged();
    return null;
  }
  const current = verifyTrackedSessionToken({ workspace, token, acceptScope: "this_computer" });
  if (current.payload?.scope === "this_computer") return null;
  if (current.error === "session expired" || current.error === "session revoked" || current.error === OWN_PASSWORD_NEEDED) return null;
  if (!current.ok) throw new SignInChanged();
  return token;
}

type Identity = Pick<UserRecord, "userId" | "username" | "passwordChangedTs"> & { rehash?: LoginRehashOutcome; previousDigest: string | null; linking?: boolean };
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
      clearSignIn(workspace, req, res, secure);
      // The page only looks whether a check is open. Without the old sign-in it can show the fields at once, for example after a new role.
      if (check && req.method === "GET") return send(200, {});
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
    const rule = signInRule(workspace), asks = (one: UserRecord) => needsSecondStep(one, rule);
    if (check && req.method === "GET") return send(200, { ...pending.view(req), ...(!activeUserRecord(workspace, prior!.userId)?.roles.includes("OWNER") && { member: true }) });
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
      if (!current || current.username !== username || current.passwordChangedTs !== prior.passwordChangedTs || !(asks(current) || prior.linking)) {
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
      if (!user.roles.includes("OWNER") && !user.secondStep) { user = await phoneLinked(workspace, user); previous = null; }
      rehash = prior.rehash;
    } else {
      const auth = authenticateUser({ workspace, username, password });
      if (!auth.ok || !auth.user) return fail(auth.error ?? "invalid credentials");
      user = auth.user;
      rehash = auth.rehash;
      const step = secondStepOf(workspace, user);
      if (step === "lost") {
        await recordLogin({ workspace, auditType: "HUMAN_LOGIN_FAILED", severity: "MEDIUM", payload: { username: named, reason: "the file of the linked phone is missing or damaged" } });
        return send(403, { code: "SECOND_STEP_LOST", error: SECOND_STEP_LOST });
      }
      if (step !== "off") {
        const account = factorAccount(workspace, user);
        if (typeof data.oneTimeCode === "string" && factorConfigured(account)) {
          ownerGeneration = checkOwnerCode(account, data.oneTimeCode) ?? undefined;
          if (!ownerGeneration) return fail("second factor refused");
          method = "authenticator";
          if (step !== "owner" && !user.secondStep) { user = await phoneLinked(workspace, user); previous = null; }
        } else {
          // Local Studio can pair the owner it just created without disclosing the bootstrap credential.
          const device = Boolean(bootstrap && local.has(req.socket.remoteAddress ?? "") && !req.headers.origin &&
            !Object.keys(req.headers).some(key => key === "forwarded" || key.startsWith("x-forwarded-")) &&
            secretEquals(data.deviceProof, createHmac("sha256", bootstrap).update(JSON.stringify(["amc-device-enrollment/v1", username, password])).digest("hex")));
          pending.start(req, res, secure, account, { username: user.username, userId: user.userId, passwordChangedTs: user.passwordChangedTs, rehash, previousDigest }, data, device || step === "unlinked");
          return send(202, { check: true });
        }
      }
    }
    if (!prior) pending.clear(req);
    const session = await createPasswordSession({ workspace, user, ownerGeneration, waitForAudit: true, seen: seenFrom(req), ttlMs: ownSignInMs(workspace, user.userId) });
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
    giveSignIn(workspace, req, res, session.token, maxAgeSec, secure);
    send(200, { ok: true, user: { userId: user.userId, username: user.username, roles: user.roles } });
  };
  /** Somebody who is signed in and has just typed the password again links a phone. The page of the sign-in does the rest. */
  const link: LinkPhone = (req, res, secure, user) => {
    const token = signInFrom(workspace, req.headers.cookie);
    pending.start(req, res, secure, factorAccount(workspace, user), { username: user.username, userId: user.userId, passwordChangedTs: user.passwordChangedTs,
      previousDigest: token ? sha256Hex(token) : null, linking: true }, {}, true);
  };
  return { handle, link, clear: pending.clear };
}
