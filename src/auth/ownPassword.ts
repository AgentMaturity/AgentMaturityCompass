/**
 * Somebody changes their own password on their profile page. They type the one they have, and whoever linked a phone types
 * its six numbers too, so an open window alone changes nothing. Every sign-in of the account ends; this window gets a new one.
 * Whoever got a password from somebody else (firstPassword.ts) chooses the first own one here too, right after the sign-in.
 */
import type { ServerResponse } from "node:http";
import { z } from "zod";
import { requestUsesHttps } from "../studio/clientAddress.js";
import { StepRefusal } from "../studio/localOwner.js";
import { writeStudioAuditEventAsync } from "../studio/studioAudit.js";
import { checkStudioPassword, sessionSigner, transportRefusal, type Signer, type SigningRequest } from "../studio/studioPassword.js";
import { sha256Hex } from "../utils/hash.js";
import { activeUserRecord, createPasswordSession, setUserPasswordAsync, signInRule, verifyTrackedSessionToken } from "./authApi.js";
import { giveSignIn, seenFrom } from "./browserSignIn.js";
import { OWN_PASSWORD_NEEDED } from "./firstPassword.js";
import { checkOwnerCode, factorConfigured } from "./ownerFactor.js";
import { passwordPolicyProblem } from "./passwordHash.js";
import type { SessionPayload } from "./sessionTokens.js";
import { ownSignInMs } from "./signInTime.js";
import { sessionActor } from "./userAudit.js";
import type { UserRole } from "./roles.js";
import { needsSecondStep, type UserRecord } from "./userSchema.js";

export const ownPasswordSchema = z.strictObject({ password: z.string().min(1).max(1_024), newPassword: z.string().min(1).max(1_024), oneTimeCode: z.string().max(32).optional() });

const NOTHING = "Nothing changed.", COUNTED_AS = "own password";
type Place = Pick<SigningRequest, "req" | "workspace" | "trustForwarded" | "signingThrottle">;
const no = (status: StepRefusal["status"], code: string, words: string, wait?: number) => new StepRefusal(status, code, `${words} ${NOTHING}`, wait);

/** The person behind the request, when the own account is one of this workspace and nobody can read the password on its way. */
export function ownAccount(ctx: SigningRequest, what: string): Signer {
  const signer = sessionSigner(ctx);
  if (ctx.auth.sessionAuthSource === "WORKSPACE_ROUTER") throw no(409, "HOST_ACCOUNT", "On a shared host people sign in with the login of the host. Ask the host administrator for a new one.");
  if (!signer || signer.userId === "local-demo") throw no(403, "ACCOUNT_NEEDED", "Sign in with your own account first.");
  if (transportRefusal(ctx) !== null) throw no(403, "PASSWORD_NOT_PRIVATE", `${what} at the computer where AMC runs, or through an encrypted address.`);
  return signer;
}

/** The roles of the person after the right password. After five wrong ones the form waits. */
export async function provenPassword(ctx: Place, signer: Signer, password: string,
  { wrong, about, refused }: { wrong: string; about: string; refused: (reason: string) => Promise<unknown> }): Promise<readonly UserRole[]> {
  const checked = checkStudioPassword(ctx, signer, password, about);
  if ("gate" in checked) {
    const { firstRefusal, retryAfterSeconds } = checked.gate, minutes = Math.ceil(retryAfterSeconds / 60);
    if (firstRefusal) await refused("too many wrong tries");
    throw no(429, "TOO_MANY_TRIES", `Too many wrong tries. Wait ${minutes === 1 ? "a minute" : `${minutes} minutes`}, then try again.`, retryAfterSeconds);
  }
  if ("result" in checked) {
    await refused("the password was wrong");
    throw no(403, "PASSWORD_WRONG", wrong);
  }
  return checked.roles;
}

/** `signedIn` false: the password is saved, and the person has to sign in again. */
type Changed = Promise<{ signedIn: boolean }>;

/** The old password, a new one that fits, and then `second` for the six numbers. Changes it, or throws. */
async function replacePassword(ctx: Place, res: ServerResponse, signer: Signer, { password, newPassword }: { password: string; newPassword: string },
  { wrong, second, still }: { wrong: string; second: (roles: readonly UserRole[], refused: (reason: string) => Promise<unknown>) => Promise<string | undefined>; still: () => boolean }): Changed {
  const { workspace } = ctx, { userId, username } = signer;
  const refused = (reason: string) => writeStudioAuditEventAsync({ workspace, auditType: "PASSWORD_RESET", severity: "MEDIUM",
    payload: { username, userId, way: "own", stage: "refused", reason } });
  const roles = await provenPassword(ctx, signer, password, { wrong, about: COUNTED_AS, refused });
  if (newPassword === password) throw no(400, "PASSWORD_SAME", "This is the password you have now.");
  if (passwordPolicyProblem(newPassword, username) !== null) throw no(400, "PASSWORD_WEAK", "Use at least 12 characters, and not your name for signing in.");
  const ownerGeneration = await second(roles, refused);
  const user = await setUserPasswordAsync({ workspace, username, password: newPassword }, { actor: sessionActor(signer), assertAuthorized: () => {
    if (!still()) throw no(403, "ACCOUNT_NEEDED", "Your sign-in ended or changed meanwhile. Sign in again.");
  } });
  return { signedIn: await signInAgain(ctx, res, user, ownerGeneration) };
}

export async function changeOwnPassword(ctx: SigningRequest, res: ServerResponse, input: z.infer<typeof ownPasswordSchema>, mayWrite: () => boolean): Changed {
  const { workspace } = ctx, signer = ownAccount(ctx, "Change your password"), { userId, username } = signer;
  return replacePassword(ctx, res, signer, input, { wrong: "The old password is not right.", still: () => mayWrite() && sessionSigner(ctx)?.userId === userId,
    async second(roles, refused) {
      const account = { kind: "workspace" as const, root: workspace, userId, username };
      if (!needsSecondStep({ roles: [...roles], secondStep: activeUserRecord(workspace, userId)?.secondStep }, signInRule(workspace)) || !factorConfigured(account)) return undefined;
      const ownerGeneration = checkOwnerCode(account, input.oneTimeCode?.replace(/\s/g, "") ?? "");
      if (ownerGeneration) return ownerGeneration;
      ctx.signingThrottle.fail(userId, sha256Hex(signer.sessionToken), COUNTED_AS);
      await refused("code of the owner refused");
      throw no(403, "CODE_WRONG", "AMC did not accept these six numbers. Wait a minute, then type the next ones from your phone.");
    } });
}

/**
 * The first own password, for a sign-in that can do nothing else yet. It goes the way the sign-in came, also through the
 * own network, where the next sign-in brings the same password. No six numbers: this sign-in has just had them.
 */
export async function chooseOwnPassword(ctx: Place, res: ServerResponse, { token, payload }: { token: string; payload: SessionPayload }, input: { password: string; newPassword: string }): Changed {
  const { workspace } = ctx, { userId, username, roles, issuedTs, ownerGeneration } = payload;
  return replacePassword(ctx, res, { userId, username, roles, sessionToken: token, sessionIssuedTs: issuedTs }, input, { wrong: "This is not the password you were given.",
    second: async () => ownerGeneration, still: () => verifyTrackedSessionToken({ workspace, token }).error === OWN_PASSWORD_NEEDED });
}

/** The password is saved. What fails from here on must not look like a password that was not. */
async function signInAgain(ctx: Place, res: ServerResponse, user: UserRecord, ownerGeneration: string | undefined): Promise<boolean> {
  const { workspace, req } = ctx, { userId, username, roles } = user;
  if (needsSecondStep(user, signInRule(workspace)) && !ownerGeneration) return false; // linking a phone belongs to the sign-in page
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
