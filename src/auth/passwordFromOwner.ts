/**
 * An owner sets a new password for somebody else on the Users page. The owner types a fresh code from their own
 * authenticator, so an open or copied session alone changes nobody's password. The person and the other owners read
 * about it on their next page (ownerNotices.ts).
 */
import { join } from "node:path";
import { z } from "zod";
import { admitLoginAttempt, createLoginThrottle } from "../studio/loginThrottle.js";
import { writeStudioAuditEventAsync } from "../studio/studioAudit.js";
import { listVerifiedUsers, setUserPasswordAsync, UsersAccountOffError } from "./authApi.js";
import { checkOwnerCode } from "./ownerFactor.js";
import { passwordPolicyProblem } from "./passwordHash.js";
import { recoveryWords } from "./passwordRecoveryWords.js";
import { sessionActor } from "./userAudit.js";
import { normalizeUsername, type UserRecord } from "./userSchema.js";

export const passwordFromOwnerSchema = z.object({ username: z.string().min(1), password: z.string().min(1), oneTimeCode: z.string().min(1) }).strict();

/** The place where wrong codes are counted. An address from a forwarded header never holds a comma, so nobody reaches it from the network. */
const COUNTED_AS = "users page, new password";

/** The answer is no: what the person reads, and the status of the route. */
export class PasswordRefusedError extends Error {
  constructor(readonly status: 400 | 403 | 404 | 409 | 429, message: string, readonly retryAfterSeconds = 0) { super(message); this.name = "PasswordRefusedError"; }
}

/** The six numbers from the phone of the owner who does this for somebody else, with one brake for all of these pages. */
export async function assertOwnerCode(workspace: string, helper: { userId: string; username: string }, code: string, refused: (reason: string) => Promise<unknown>): Promise<void> {
  const throttle = createLoginThrottle({ directory: join(workspace, ".amc") });
  let wait = 0;
  try {
    await admitLoginAttempt(throttle, { username: helper.username, clientIp: COUNTED_AS, addressTrusted: true,
      refuse: seconds => { wait = Math.max(1, seconds); }, audit: () => refused("too many wrong tries") });
  } catch (error) { if (!wait) throw error; }
  if (wait) throw new PasswordRefusedError(429, recoveryWords.tooMany(wait), wait);
  if (!checkOwnerCode({ kind: "workspace", root: workspace, userId: helper.userId, username: helper.username }, code)) {
    throttle.fail(helper.username, COUNTED_AS, true);
    await refused("code of the owner refused");
    throw new PasswordRefusedError(403, "AMC did not accept that code. Wait a minute, then type the next one from your phone. Nothing changed.");
  }
  throttle.succeed(helper.username, COUNTED_AS);
}

export async function setPasswordAsOwner(workspace: string, by: { userId: string | null; username: string | null; sessionAuthSource?: string },
  input: z.infer<typeof passwordFromOwnerSchema>, assertAuthorized: () => void, onAudit?: (id: string | null) => void): Promise<UserRecord> {
  assertAuthorized();
  // The phone of a shared-host login belongs to the host, and nobody signs in there with an account of the workspace.
  if (by.sessionAuthSource === "WORKSPACE_ROUTER") throw new PasswordRefusedError(409, "On a shared host people sign in with the login of the host. Ask the host administrator for a new one. Nothing changed.");
  const helper = { userId: by.userId ?? "", username: by.username ?? "" };
  const person = listVerifiedUsers(workspace).users.find(user => user.username.toLowerCase() === normalizeUsername(input.username).toLowerCase());
  if (!person) throw new PasswordRefusedError(404, "There is no account with that name here. Nothing changed.");
  if (person.userId === helper.userId) throw new PasswordRefusedError(409, "This is your own account. Change your password on Your profile: it asks for the one you have now. Nothing changed.");
  if (person.status !== "ACTIVE") throw new UsersAccountOffError(person.username);
  const problem = passwordPolicyProblem(input.password, person.username);
  if (problem) throw new PasswordRefusedError(400, problem);

  const record = (stage: "refused" | "not-saved", reason: string) => writeStudioAuditEventAsync({ workspace, auditType: "PASSWORD_RESET", severity: "HIGH",
    payload: { username: person.username, userId: person.userId, way: "owner", stage, reason, by: helper.username } });
  await assertOwnerCode(workspace, helper, input.oneTimeCode, reason => record("refused", reason));
  try {
    return await setUserPasswordAsync({ workspace, username: person.username, password: input.password }, { assertAuthorized, actor: sessionActor(helper), onAudit });
  } catch (error) {
    await record("not-saved", "not saved").catch((failed: unknown) => { process.stderr.write(`AMC: a password that was not saved is not in the record: ${failed instanceof Error ? failed.message : String(failed)}\n`); });
    throw error;
  }
}
