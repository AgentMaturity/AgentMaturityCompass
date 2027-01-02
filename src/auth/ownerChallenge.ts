import { randomBytes } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { sha256Hex } from "../utils/hash.js";
import { parseCookieHeader } from "./sessionTokens.js";
import { acceptOwnerLink } from "./ownerLink.js";
import { beginEnrollment, checkOwnerCode, factorConfigured, type FactorAccount } from "./ownerFactor.js";

export interface CodeInput { ownerSetup?: unknown; oneTimeCode?: unknown; recoveryCode?: unknown }
type Pending<T> = {
  account: FactorAccount; identity: T; expires: number; attempts: number;
  enrollment?: ReturnType<typeof beginEnrollment>;
};
const cookieName = "amc_owner_check";
const text = (value: unknown) => typeof value === "string" && value.length <= 256 ? value.trim() : "";

/** The temporary cookie can only finish a password sign-in. It is never an AMC user session. */
export function ownerChecks<T>(cookiePath = "/") {
  const entries = new Map<string, Pending<T>>();
  const idOf = (req: IncomingMessage) => {
    try { return sha256Hex(parseCookieHeader(req.headers.cookie, cookieName) ?? ""); }
    catch (error) {
      // A damaged pending cookie cannot identify a challenge or prevent a fresh sign-in.
      if (!(error instanceof URIError)) throw error;
      return "";
    }
  };
  const clear = (req: IncomingMessage) => { entries.delete(idOf(req)); };
  const pending = (req: IncomingMessage) => {
    const found = entries.get(idOf(req));
    if (found && Date.now() < found.expires && found.attempts < 5) return found;
    clear(req);
    return null;
  };
  const view = (req: IncomingMessage) => {
    const task = pending(req);
    if (!task) return null;
    const { account, enrollment } = task;
    if (enrollment) return { step: "enroll", username: account.username, ...enrollment.view };
    return { step: factorConfigured(account) ? "code" : "link", username: account.username };
  };
  const start = (req: IncomingMessage, res: ServerResponse, secure: boolean, account: FactorAccount,
    identity: T, input: CodeInput, trustedSetup = false, path = cookiePath) => {
    clear(req);
    const now = Date.now();
    for (const [id, value] of entries) if (value.expires <= now || value.attempts >= 5) entries.delete(id);
    if (entries.size >= 128) entries.delete(entries.keys().next().value!);
    const task: Pending<T> = { account, identity, expires: now + 600_000, attempts: 0 };
    if (!factorConfigured(account) && (trustedSetup || acceptOwnerLink(account, text(input.ownerSetup))))
      task.enrollment = beginEnrollment(account);
    const token = "mfa1_" + randomBytes(32).toString("base64url");
    entries.set(sha256Hex(token), task);
    res.setHeader("set-cookie", `${cookieName}=${token}; HttpOnly${secure ? "; Secure" : ""}; SameSite=Strict; Path=${path}; Max-Age=600`);
  };
  const finish = (req: IncomingMessage, input: CodeInput) => {
    const task = pending(req);
    if (!task) return null;
    task.attempts++;
    const { account, enrollment } = task;
    const code = text(input.oneTimeCode);
    if (enrollment) {
      const generation = enrollment.confirm(code);
      if (!generation) return null;
      clear(req);
      return { generation, method: "enrollment" };
    }
    if (input.recoveryCode !== undefined || input.ownerSetup !== undefined) {
      const recovery = text(input.recoveryCode);
      if (input.recoveryCode !== undefined && (!recovery || input.ownerSetup !== undefined)) return null;
      try {
        if (recovery) task.enrollment = beginEnrollment(account, recovery);
        else if (acceptOwnerLink(account, text(input.ownerSetup))) task.enrollment = beginEnrollment(account);
        if (task.enrollment) { task.attempts = 0; return { generation: null, method: recovery ? "recovery" : "pairing" }; }
      } catch { return null; }
      return null;
    }
    const generation = checkOwnerCode(account, code);
    if (!generation) return null;
    clear(req);
    return { generation, method: "authenticator" };
  };
  return { start, view, finish, clear, identity: (req: IncomingMessage) => pending(req)?.identity };
}
