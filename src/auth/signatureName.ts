/**
 * An owner corrects the name that somebody puts on signatures (docs/RBAC.md). The person sets it once. A signature that is
 * there already keeps its name, because the name stands in the record itself.
 */
import { z } from "zod";
import { StepRefusal } from "../studio/localOwner.js";
import { writeStudioAuditEventAsync } from "../studio/studioAudit.js";
import type { SigningRequest } from "../studio/studioPassword.js";
import { listVerifiedUsers, mutateUsersConfigAsync, UsersChangedError } from "./authApi.js";
import { assertOwnerCode } from "./passwordFromOwner.js";
import { checkNames } from "./printedName.js";
import { ownerChange } from "./signInRules.js";
import { recordUserChange } from "./userAudit.js";
import { normalizeUsername } from "./userSchema.js";

const no = (status: StepRefusal["status"], code: string, words: string): StepRefusal => new StepRefusal(status, code, `${words} Nothing was saved.`);

export const signatureNameSchema = z.strictObject({ username: z.string().min(1).max(256), fullName: z.string().min(1).max(256), oneTimeCode: z.string().min(1).max(32) });
export async function correctSignatureName(ctx: SigningRequest, input: z.infer<typeof signatureNameSchema>, mayWrite: () => boolean): Promise<{ username: string; fullName: string }> {
  const { workspace } = ctx, { owner, actor, assertAuthorized } = ownerChange(ctx, mayWrite);
  const { users } = listVerifiedUsers(workspace), person = users.find(user => user.username.toLowerCase() === normalizeUsername(input.username).toLowerCase());
  if (!person || person.status !== "ACTIVE") throw no(404, "NO_ACCOUNT", "There is no such account here.");
  const { userId, username, roles, fullName: formerName } = person;
  if (!formerName) throw no(409, "NO_NAME_YET", `${username} has no name for signatures yet. The person sets it on Your profile.`);
  // What is wrong with the name is said first, so that a slip of the hand does not cost the six numbers.
  if (checkNames(users, username, input.fullName, userId) === formerName) throw no(409, "SAME_NAME", "This is the name already.");
  await assertOwnerCode(workspace, owner, input.oneTimeCode.replace(/\s/g, ""), reason => writeStudioAuditEventAsync({ workspace, auditType: "HUMAN_LOGIN_FAILED", severity: "MEDIUM",
    payload: { userId: owner.userId, username: owner.username, reason: `${reason} at the name for signatures of ${username}` } }));
  const fullName = await mutateUsersConfigAsync(workspace, current => {
    const now = current?.users.find(user => user.userId === userId);
    if (!current || now?.status !== "ACTIVE" || now.fullName !== formerName) throw new UsersChangedError();
    const result = checkNames(current.users, username, input.fullName, userId)!;
    return { result, config: { ...current, updatedTs: Date.now(), users: current.users.map(user => user === now ? { ...now, fullName: result } : user) } };
  }, { actor, assertAuthorized });
  await recordUserChange(workspace, { action: "name-corrected", username, userId, roles, fullName, formerName, actor });
  return { username, fullName };
}
