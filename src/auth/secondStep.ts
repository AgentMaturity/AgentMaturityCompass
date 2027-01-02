/**
 * The second step at the sign-in for people who are not owners (docs/RBAC.md): six numbers from their phone. Whether
 * somebody has it stands in the signed list of accounts, never only in the file of the phone, so that taking that file
 * away opens nothing. The numbers, the spare codes and the brake are those of owners (ownerFactor.ts).
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import { z } from "zod";
import { requestUsesHttps } from "../studio/clientAddress.js";
import { StepRefusal } from "../studio/localOwner.js";
import { writeStudioAuditEventAsync } from "../studio/studioAudit.js";
import type { SigningRequest } from "../studio/studioPassword.js";
import { vaultStatus } from "../vault/vault.js";
import { activeUserRecord, listVerifiedUsers, mutateUsersConfigAsync, signInRule, UsersChangedError } from "./authApi.js";
import { factorConfigured, forgetFactor, type FactorAccount } from "./ownerFactor.js";
import { ownAccount, provenPassword } from "./ownPassword.js";
import { assertOwnerCode } from "./passwordFromOwner.js";
import { revokeUserSessions } from "./sessionRecords.js";
import { ownerHere } from "./signInRules.js";
import { recordUserChange, sessionActor, type UserChangeActor } from "./userAudit.js";
import { needsSecondStep, normalizeUsername, type UserRecord } from "./userSchema.js";

export const SECOND_STEP_LOST = "AMC cannot check your second step. Ask an owner to take it off.";
const NOTHING = "Nothing changed.";
const no = (status: StepRefusal["status"], code: string, words: string): StepRefusal => new StepRefusal(status, code, `${words} ${NOTHING}`);

export const factorAccount = (workspace: string, { userId, username }: Pick<UserRecord, "userId" | "username">): FactorAccount =>
  ({ kind: "workspace", root: workspace, userId, username });

/** "off", "owner" for the way of owners, "linked" and "unlinked" for the others. "lost": the list names a phone, and its file is missing or damaged. */
export function secondStepOf(workspace: string, user: UserRecord): "off" | "owner" | "linked" | "unlinked" | "lost" {
  if (!needsSecondStep(user, signInRule(workspace))) return "off";
  if (user.roles.includes("OWNER")) return "owner";
  try { return factorConfigured(factorAccount(workspace, user)) ? "linked" : user.secondStep ? "lost" : "unlinked"; }
  catch (error) {
    if (!vaultStatus(workspace).unlocked) throw error; // nothing is damaged, AMC only cannot look now
    return "lost";
  }
}

async function setSecondStep(workspace: string, user: UserRecord, on: boolean, actor: UserChangeActor, assertAuthorized?: () => void): Promise<UserRecord> {
  const changed = await mutateUsersConfigAsync(workspace, current => {
    const now = current!.users.find(one => one.userId === user.userId);
    if (!now || now.status !== "ACTIVE" || now.passwordChangedTs !== user.passwordChangedTs) throw new UsersChangedError();
    const { secondStep: _secondStep, ...rest } = now, result: UserRecord = on ? { ...rest, secondStep: true } : rest;
    return { result, config: { ...current!, updatedTs: Date.now(), users: current!.users.map(one => one === now ? result : one) } };
  }, { actor, ...(assertAuthorized && { assertAuthorized }) });
  await recordUserChange(workspace, { action: on ? "second-step-on" : "second-step-off", username: user.username, userId: user.userId, actor });
  return changed;
}

const refusedRow = (workspace: string, { userId, username }: Pick<UserRecord, "userId" | "username">, reason: string) =>
  writeStudioAuditEventAsync({ workspace, auditType: "HUMAN_LOGIN_FAILED", severity: "MEDIUM", payload: { userId, username, reason } });

/** The person has typed the password and the right six numbers. From now on the signed list asks for them, and every sign-in from before has ended. */
export async function phoneLinked(workspace: string, user: UserRecord): Promise<UserRecord> {
  const linked = await setSecondStep(workspace, user, true, sessionActor(user));
  revokeUserSessions(workspace, user.userId);
  return linked;
}

/** Puts the check of the sign-in page in front of this browser, so that the person links a phone there (ownerLogin.ts). */
export type LinkPhone = (req: IncomingMessage, res: ServerResponse, secure: boolean, user: UserRecord) => void;

export const secondStepSchema = z.strictObject({ password: z.string().max(1_024).optional() });
export async function startSecondStep(ctx: SigningRequest, res: ServerResponse, input: z.infer<typeof secondStepSchema>): Promise<{ check: true }> {
  const { workspace, req } = ctx, signer = ownAccount(ctx, "Link your phone");
  if (!input.password) throw no(400, "PASSWORD_NEEDED", "A new phone needs your password first.");
  await provenPassword(ctx, signer, input.password, { wrong: "This is not the right password.", about: "second step",
    refused: reason => refusedRow(workspace, signer, `${reason} before linking a phone`) });
  const user = activeUserRecord(workspace, signer.userId);
  if (!user || !ctx.linkPhone) throw no(403, "ACCOUNT_NEEDED", "Your sign-in ended or changed meanwhile. Sign in again.");
  if (secondStepOf(workspace, user) !== "off") throw no(409, "SECOND_STEP_ON", "You have a second step already. For another phone, sign out and use one of your recovery codes when you sign in.");
  if (!vaultStatus(workspace).unlocked) throw no(423, "VAULT_LOCKED", "AMC cannot link a phone while its key store is locked. Ask an owner to unlock it.");
  ctx.linkPhone(req, res, requestUsesHttps(req, ctx.trustForwarded), user);
  return { check: true };
}

export const secondStepOffSchema = z.strictObject({ username: z.string().min(1).max(256), oneTimeCode: z.string().min(1).max(32) });
/** An owner helps somebody who has neither the phone nor a spare code. */
export async function takeSecondStepOff(ctx: SigningRequest, input: z.infer<typeof secondStepOffSchema>, mayWrite: () => boolean): Promise<{ username: string }> {
  const { workspace } = ctx, owner = ownerHere(ctx);
  const person = listVerifiedUsers(workspace).users.find(user => user.username.toLowerCase() === normalizeUsername(input.username).toLowerCase());
  if (!person || person.status !== "ACTIVE") throw no(404, "NO_ACCOUNT", "There is no such account here.");
  if (person.roles.includes("OWNER")) throw no(409, "OWNER_NEEDS_STEP", "An owner always signs in with a second step.");
  const { username, userId } = person, actor = sessionActor(owner);
  await assertOwnerCode(workspace, owner, input.oneTimeCode.replace(/\s/g, ""), reason => refusedRow(workspace, owner, `${reason} at the second step of ${username}`));
  // The list first: a file without its word in the list opens nothing and closes nothing.
  await setSecondStep(workspace, person, false, actor, () => {
    if (!mayWrite() || ownerHere(ctx).userId !== owner.userId) throw no(403, "ACCOUNT_NEEDED", "Your sign-in ended or changed meanwhile. Sign in again.");
  });
  revokeUserSessions(workspace, userId); // the phone may be in strange hands
  forgetFactor(factorAccount(workspace, person));
  return { username };
}
