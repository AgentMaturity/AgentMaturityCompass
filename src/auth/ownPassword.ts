/**
 * Somebody changes their own password on their profile page. They type the one they have, and whoever linked a phone types
 * its six numbers too, so an open window alone changes nothing. Every sign-in of the account ends; this window gets a new one.
 */
import type { ServerResponse } from "node:http";
import { z } from "zod";
import { requestUsesHttps } from "../studio/clientAddress.js";
import { StepRefusal } from "../studio/localOwner.js";
import { writeStudioAuditEventAsync } from "../studio/studioAudit.js";
import { checkStudioPassword, sessionSigner, transportRefusal, type SigningRequest } from "../studio/studioPassword.js";
import { sha256Hex } from "../utils/hash.js";
import { createPasswordSession, setUserPasswordAsync } from "./authApi.js";
import { giveSignIn, seenFrom } from "./browserSignIn.js";
import { checkOwnerCode, factorConfigured } from "./ownerFactor.js";
import { passwordPolicyProblem } from "./passwordHash.js";
import { ownSignInMs } from "./signInTime.js";
import { sessionActor } from "./userAudit.js";
import type { UserRecord } from "./userSchema.js";

export const ownPasswordSchema = z.strictObject({ password: z.string().min(1).max(1_024), newPassword: z.string().min(1).max(1_024), oneTimeCode: z.string().max(32).optional() });

const NOTHING = "Nothing changed.", COUNTED_AS = "own password";
const no = (status: StepRefusal["status"], code: string, words: string, wait?: number) => new StepRefusal(status, code, `${words} ${NOTHING}`, wait);

/** Changes it, or throws. `signedIn` false: the password is saved, and the person has to sign in again. */
export async function changeOwnPassword(ctx: SigningRequest, res: ServerResponse, input: z.infer<typeof ownPasswordSchema>, mayWrite: () => boolean): Promise<{ signedIn: boolean }> {
  const { workspace, auth } = ctx, signer = sessionSigner(ctx);
  if (auth.sessionAuthSource === "WORKSPACE_ROUTER") throw no(409, "HOST_ACCOUNT", "On a shared host people sign in with the login of the host. Ask the host administrator for a new one.");
  if (!signer || signer.userId === "local-demo") throw no(403, "ACCOUNT_NEEDED", "Sign in with your own account first.");
  if (transportRefusal(ctx) !== null) throw no(403, "PASSWORD_NOT_PRIVATE", "Change your password at the computer where AMC runs, or through an encrypted address.");
  const { userId, username } = signer;
  const refused = (reason: string) => writeStudioAuditEventAsync({ workspace, auditType: "PASSWORD_RESET", severity: "MEDIUM",
    payload: { username, userId, way: "own", stage: "refused", reason } });

  const checked = checkStudioPassword(ctx, signer, input.password, COUNTED_AS);
  if ("gate" in checked) {
    const { firstRefusal, retryAfterSeconds } = checked.gate, minutes = Math.ceil(retryAfterSeconds / 60);
    if (firstRefusal) await refused("too many wrong tries");
    throw no(429, "TOO_MANY_TRIES", `Too many wrong tries. Wait ${minutes === 1 ? "a minute" : `${minutes} minutes`}, then try again.`, retryAfterSeconds);
  }
  if ("result" in checked) {
    await refused("the old password was wrong");
    throw no(403, "PASSWORD_WRONG", "The old password is not right.");
  }
  if (input.newPassword === input.password) throw no(400, "PASSWORD_SAME", "This is the password you have now.");
  if (passwordPolicyProblem(input.newPassword, username) !== null) throw no(400, "PASSWORD_WEAK", "Use at least 12 characters, and not your name for signing in.");

  const account = { kind: "workspace" as const, root: workspace, userId, username };
  let ownerGeneration: string | undefined;
  if (checked.roles.includes("OWNER") && factorConfigured(account)) {
    ownerGeneration = checkOwnerCode(account, input.oneTimeCode?.replace(/\s/g, "") ?? "") ?? undefined;
    if (!ownerGeneration) {
      ctx.signingThrottle.fail(userId, sha256Hex(signer.sessionToken), COUNTED_AS);
      await refused("code of the owner refused");
      throw no(403, "CODE_WRONG", "AMC did not accept these six numbers. Wait a minute, then type the next ones from your phone.");
    }
  }
  const user = await setUserPasswordAsync({ workspace, username, password: input.newPassword }, { actor: sessionActor(signer), assertAuthorized: () => {
    if (!mayWrite() || sessionSigner(ctx)?.userId !== userId) throw no(403, "ACCOUNT_NEEDED", "Your sign-in ended or changed meanwhile. Sign in again.");
  } });
  return { signedIn: await signInAgain(ctx, res, user, ownerGeneration) };
}

/** The password is saved. What fails from here on must not look like a password that was not. */
async function signInAgain(ctx: SigningRequest, res: ServerResponse, user: UserRecord, ownerGeneration: string | undefined): Promise<boolean> {
  const { workspace, req } = ctx, { userId, username, roles } = user;
  if (roles.includes("OWNER") && !ownerGeneration) return false; // linking a phone belongs to the sign-in page
  try {
    await writeStudioAuditEventAsync({ workspace, auditType: "HUMAN_LOGIN_SUCCESS", severity: "LOW",
      payload: { userId, username, roles, method: "password", stage: "credentials-verified", reason: "password changed" } });
    const { token, payload } = await createPasswordSession({ workspace, user, ownerGeneration, seen: seenFrom(req), ttlMs: ownSignInMs(workspace, userId) });
    giveSignIn(workspace, req, res, token, Math.floor((payload.expiresTs - Date.now()) / 1_000), requestUsesHttps(req, ctx.trustForwarded));
    return true;
  } catch (error) {
    process.stderr.write(`AMC: ${username} has a new password and has to sign in again (${error instanceof Error ? error.message : String(error)}).\n`);
    return false;
  }
}
