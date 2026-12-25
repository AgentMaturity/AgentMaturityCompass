/**
 * "Lock AMC" (docs/RBAC.md). A locked sign-in answers nothing until the same person types the password again. It is not
 * signing out: chats, handed-over work and the sign-in at an AI company go on. The lock stands in the record of the
 * sign-in, so every window of this browser is locked with it.
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import { z } from "zod";
import type { SigningThrottle } from "../studio/loginThrottle.js";
import { writeStudioAuditEventAsync } from "../studio/studioAudit.js";
import { sha256Hex } from "../utils/hash.js";
import { authenticateUser, signInFrom, verifyTrackedSessionToken } from "./authApi.js";
import { lockSignIn, noteHere, openSignIn, SIGN_IN_LOCKED, SignInChanged } from "./sessionRecords.js";
import type { SessionPayload } from "./sessionTokens.js";

const LOCK_ROUTES = ["/auth/lock", "/auth/unlock", "/auth/here"];
/** What a locked browser may still ask: the ways in and out, and what everybody may read. */
const OPEN = new Set(["/auth/start", "/auth/login", "/auth/first-owner", "/auth/owner-check", "/auth/unlock", "/auth/logout", "/auth/organisation", "/health", "/healthz", "/readyz"]);
const unlockRequest = z.strictObject({ password: z.string().min(1).max(4_096) });

type Answer = (status: number, body: { ok?: true; code?: string; error?: string; username?: string }) => void;
type Person = Pick<SessionPayload, "userId" | "username">;

const recorded = (workspace: string, auditType: string, { userId, username }: Person, more: Record<string, unknown> = {}) =>
  writeStudioAuditEventAsync({ workspace, auditType, severity: "LOW", payload: { userId, username, ...more } });

/** The lock holds also when its record cannot be written. */
async function lock(workspace: string, token: string, person: Person, by: "person" | "time"): Promise<void> {
  if (!lockSignIn({ workspace, token })) return;
  try { await recorded(workspace, "HUMAN_LOGIN_LOCKED", person, { by }); }
  catch (error) { process.stderr.write(`AMC: ${person.username} is locked, but the record of it was not written: ${error instanceof Error ? error.message : String(error)}\n`); }
}

/** The answer for a locked browser, or null. The first question after the chosen minutes finds the lock and writes it down. */
export async function lockedAnswer(workspace: string, req: IncomingMessage, pathname: string): Promise<Parameters<Answer>[1] | null> {
  const token = OPEN.has(pathname) ? null : signInFrom(workspace, req.headers.cookie);
  if (!token) return null;
  const { error, payload } = verifyTrackedSessionToken({ workspace, token });
  if (error !== SIGN_IN_LOCKED || !payload) return null;
  try { await lock(workspace, token, payload, "time"); } catch (failed) { if (!(failed instanceof SignInChanged)) throw failed; }
  return { code: "LOCKED", error: "AMC is locked. Type your password to open it again.", username: payload.username };
}

interface LockRequest {
  readonly workspace: string; readonly req: IncomingMessage; readonly res: ServerResponse; readonly pathname: string;
  readonly origins: readonly string[]; readonly throttle: SigningThrottle; readonly read: () => Promise<string>;
  readonly answer: Answer;
  /** Ends the open lines for news that no longer count. */
  readonly closeNews: () => void;
}

/** POST /auth/lock, /auth/unlock and /auth/here. False when the request is for somebody else. */
export async function answerLockRoute({ workspace, req, res, pathname, origins, throttle, read, answer, closeNews }: LockRequest): Promise<boolean> {
  if (req.method !== "POST" || !LOCK_ROUTES.includes(pathname)) return false;
  // Another page of this computer sends the cookie too, so the page has to be one of AMC.
  if (!req.headers.origin || !origins.includes(req.headers.origin) || (req.headers["sec-fetch-site"] ?? "same-origin") !== "same-origin") {
    answer(403, { error: "Use a page of AMC in this browser." });
    return true;
  }
  const body = await read(), token = signInFrom(workspace, req.headers.cookie);
  const { ok, payload, error, authSource } = token ? verifyTrackedSessionToken({ workspace, token }) : { ok: false, payload: null, error: "", authSource: undefined };
  const locked = error === SIGN_IN_LOCKED;
  if (!token || !payload || !(ok || locked)) answer(401, { code: "SIGN_IN_ENDED", error: "This sign-in has ended. Sign in again." });
  else if (ok && (authSource !== "LOCAL_USER" || payload.userId === "local-demo")) answer(409, { code: "NO_PASSWORD_HERE", error: "AMC cannot lock this sign-in, because its password is not kept here. Sign out instead." });
  else {
    try {
      if (pathname === "/auth/unlock") { if (locked) await unlock({ workspace, token, payload, body, throttle, res, answer }); else answer(200, { ok: true }); }
      else {
        if (pathname === "/auth/here") noteHere({ workspace, token });
        else { await lock(workspace, token, payload, "person"); closeNews(); }
        answer(200, { ok: true });
      }
    } catch (failed) {
      if (!(failed instanceof SignInChanged)) throw failed;
      answer(401, { code: "SIGN_IN_ENDED", error: "This sign-in has ended. Sign in again." });
    }
  }
  return true;
}

async function unlock({ workspace, token, payload, body, throttle, res, answer }: Pick<LockRequest, "workspace" | "throttle" | "res" | "answer"> & { token: string; payload: SessionPayload; body: string }): Promise<void> {
  const { userId, username } = payload, session = sha256Hex(token);
  let words: unknown;
  try { words = JSON.parse(body); } catch { /* the check below refuses it */ }
  const typed = unlockRequest.safeParse(words);
  if (!typed.success) return answer(400, { code: "INPUT_INVALID", error: "Type your password." });
  const gate = throttle.check(userId, session);
  if (!gate.allowed) {
    const minutes = Math.ceil(gate.retryAfterSeconds / 60);
    if (gate.firstRefusal) await recorded(workspace, "HUMAN_LOGIN_THROTTLED", payload, { purpose: "lock" });
    res.setHeader("retry-after", String(gate.retryAfterSeconds));
    return answer(429, { code: "TOO_MANY_TRIES", error: `Too many wrong passwords. Wait ${minutes === 1 ? "a minute" : `${minutes} minutes`}, then try again.` });
  }
  // The person comes from the sign-in, never from the request.
  const { ok, user } = authenticateUser({ workspace, username, password: typed.data.password });
  if (!ok || user?.userId !== userId) {
    throttle.fail(userId, session, "lock");
    await recorded(workspace, "HUMAN_LOGIN_FAILED", payload, { reason: "wrong password at the lock" });
    // 403, not 401: a page takes 401 for a sign-in that has ended.
    return answer(403, { code: "PASSWORD_WRONG", error: "This is not the right password." });
  }
  throttle.succeed(userId, session, "lock");
  await recorded(workspace, "HUMAN_LOGIN_OPENED", payload);
  openSignIn({ workspace, token });
  answer(200, { ok: true });
}
