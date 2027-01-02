import type { IncomingMessage, ServerResponse } from "node:http";
import { sha256Hex } from "../utils/hash.js";
import { ownerChecks, type CodeInput } from "../auth/ownerChallenge.js";
import { checkOwnerCode } from "../auth/ownerFactor.js";
import { nameForRecord } from "../auth/passwordRecoveryWords.js";
import { localPasswordLogin } from "../identity/identityApi.js";
import type { IdentityConfig } from "../identity/identityConfig.js";
import { admitLoginAttempt, createLoginThrottle } from "../studio/loginThrottle.js";
import { writeControlJson, writeControlError } from "../utils/controlHttpResponses.js";
import { appendHostAudit, findHostUserById, listHostUsers } from "./hostDb.js";
import { currentHostProof, hostProof, ownerAccount, privilegedHostUser, type HostPrincipal, type HostProof } from "./hostOwner.js";

type Context = {
  req: IncomingMessage; res: ServerResponse; config: IdentityConfig; route: string; check: boolean; path: string;
  trustedHttps: boolean; clientIp: string; addressTrusted: boolean; origins: readonly string[];
  read: () => Promise<string>; policy: { valid: boolean; reason?: string | null };
};
type SignedIn = { user: HostPrincipal; proof: HostProof };
type Input = CodeInput & { username?: unknown; password?: unknown };

/** Include every matching cookie in browser order. A tenant and the host can
 * both use amc_session with different paths. Keep only a digest in the challenge. */
function browserSessionDigest({ req, config }: Context, legacyCookieName: string) {
  const identityCookie = config.identity.session.cookieName;
  const names = new Set([identityCookie, legacyCookieName, "amc_session"]);
  const sessions = (req.headers.cookie ?? "").split(";").map(item => item.trim())
    .filter(item => names.has(item.split("=", 1)[0]!));
  return sha256Hex(JSON.stringify([identityCookie, sessions]));
}


/** The host and every tenant share failure counters. Pending cookies are bound to their original route. */
export function hostPasswordFlow(hostDir: string, legacyCookieName: string) {
  const throttle = createLoginThrottle({ directory: hostDir });
  const pending = ownerChecks<{ route: string; user: HostPrincipal; previousDigest: string }>();
  async function verify(ctx: Context): Promise<SignedIn | null> {
    const { req, res, config, route, check, clientIp, addressTrusted } = ctx;
    const send = (status: number, body: unknown) => { writeControlJson(res, status, body); return null; };
    const refuse = (status: number, error: string) => { writeControlError(res, status, error); return null; };
    const prior = check ? pending.identity(req) : undefined;
    if ((req.headers.origin && !ctx.origins.includes(req.headers.origin)) ||
        (req.headers["sec-fetch-site"] && req.headers["sec-fetch-site"] !== "same-origin") ||
        (check && req.method === "POST" && req.headers["content-type"]?.split(";")[0]?.trim() !== "application/json"))
      return refuse(403, "Use the sign-in page on this device.");
    if (check && prior?.route !== route) return req.method === "GET" ? send(200, {}) : refuse(401, "Sign-in expired.");
    if (!ctx.policy.valid && ctx.policy.reason !== "identity config missing")
      return refuse(503, "IDENTITY_CONFIG_UNTRUSTED");
    const previousDigest = browserSessionDigest(ctx, legacyCookieName);
    if (prior && prior.previousDigest !== previousDigest) {
      pending.clear(req);
      if (req.method === "GET") return send(200, {});
      appendHostAudit(hostDir, "HUMAN_LOGIN_FAILED", prior.user.username, { route, secondFactor: true, reason: "browser sign-in changed" });
      return refuse(401, "Sign-in expired.");
    }
    const { localAuth } = config.identity;
    if (!localAuth.enabled || !localAuth.passwordLoginEnabled)
      return refuse(403, "local password login disabled by identity policy");
    const current = prior ? findHostUserById(hostDir, prior.user.userId) : undefined;
    if (prior && (!current || current.disabled || current.username !== prior.user.username || !privilegedHostUser(hostDir, current))) {
      pending.clear(req);
      return refuse(401, "Sign in again.");
    }
    if (check && req.method === "GET") return send(200, pending.view(req));
    const data: Input = JSON.parse(await ctx.read()) ?? {};
    const username = prior?.user.username ?? (typeof data.username === "string" ? data.username : "");
    const named = nameForRecord(username, () => listHostUsers(hostDir).some(one => one.username.toLowerCase() === username.trim().toLowerCase())) || null;
    if (!await admitLoginAttempt(throttle, { username, clientIp, addressTrusted,
      refuse: (retryAfter, message) => { res.setHeader("retry-after", String(retryAfter)); refuse(429, message); },
      audit: () => appendHostAudit(hostDir, "HUMAN_LOGIN_THROTTLED", named, { route, clientIp }) })) return null;
    const fail = () => {
      throttle.fail(username, clientIp, addressTrusted);
      appendHostAudit(hostDir, "HUMAN_LOGIN_FAILED", named, { route, secondFactor: check });
      return refuse(401, "invalid credentials");
    };
    let user: HostPrincipal, generation: string | undefined;
    if (prior && current) {
      const result = pending.finish(req, data);
      if (!result) return fail();
      if (!result.generation) {
        appendHostAudit(hostDir, result.method === "recovery" ? "OWNER_RECOVERY_STARTED" : "OWNER_PAIRING_STARTED",
          current.username, { route, userId: current.userId });
        return send(202, { check: true });
      }
      generation = result.generation;
      user = { userId: current.userId, username: current.username, isHostAdmin: current.isHostAdmin };
    } else {
      const password = typeof data.password === "string" ? data.password : "";
      let login: ReturnType<typeof localPasswordLogin>;
      try { login = localPasswordLogin({ hostDir, config, username, password }); } catch { return fail(); }
      if (!login.ok || !login.user) return fail();
      user = login.user;
      if (privilegedHostUser(hostDir, user)) {
        const account = ownerAccount(hostDir, user);
        if (typeof data.oneTimeCode === "string") {
          generation = checkOwnerCode(account, data.oneTimeCode) ?? undefined;
          if (!generation) return fail();
        } else {
          pending.start(req, res, ctx.trustedHttps, account, { route, user, previousDigest }, data, false, ctx.path);
          return send(202, { check: true });
        }
      }
    }
    if (!currentHostProof(hostDir, user, generation)) return fail();
    if (!check) pending.clear(req);
    throttle.succeed(username, clientIp);
    return { user, proof: hostProof(generation) };
  }
  return { verify, clear: pending.clear };
}
