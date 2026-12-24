/**
 * An account that ends by itself, and somebody who answers for a person who is away (docs/RBAC.md). Both stand in the
 * signed list of accounts. Whether they count now is decided where the list is read (`asItCounts`), so nothing has to run
 * at the end of the day.
 */
import { z } from "zod";
import { StepRefusal } from "../studio/localOwner.js";
import type { SigningRequest } from "../studio/studioPassword.js";
import { mutateUsersConfigAsync, type UsersMutationOptions } from "./authApi.js";
import { assertAccountMade } from "./firstPerson.js";
import type { UserRole } from "./roles.js";
import { ownerChange } from "./signInRules.js";
import { cliActor, recordUserChange, type UserChange } from "./userAudit.js";
import { asItCounts, assertEndDay, endOfDay, normalizeUsername, remainingOwner, userRoleSchema, type UserRecord } from "./userSchema.js";

const LENDABLE: readonly UserRole[] = ["APPROVER", "AUDITOR", "OPERATOR"];
const no = (status: StepRefusal["status"], code: string, words: string): StepRefusal => new StepRefusal(status, code, `${words} Nothing was saved.`);
const sameName = (user: UserRecord, username: string): boolean => user.username.toLowerCase() === normalizeUsername(username).toLowerCase();

/** Saves `change(the stored account)` and its record. An account that ended by its day can still be changed, one that was taken out cannot. */
async function changeAccount(workspace: string, username: string, action: UserChange["action"], opts: UsersMutationOptions,
  change: (user: UserRecord, users: readonly UserRecord[]) => UserRecord): Promise<UserRecord> {
  const changed = await mutateUsersConfigAsync(workspace, current => {
    const file = current!, user = file.users.find(one => sameName(one, username));
    assertAccountMade(file.users);
    if (!user || user.status !== "ACTIVE") throw no(404, "NO_ACCOUNT", "There is no such account here.");
    const result = change(user, file.users), users = file.users.map(one => one === user ? result : one);
    if (!users.some(remainingOwner)) throw no(409, "OWNER_REMAINS", "An owner without an end must remain.");
    return { result, config: { ...file, updatedTs: Date.now(), users } };
  }, opts);
  const { userId, endsTs, lent } = changed;
  await recordUserChange(workspace, { action, username: changed.username, userId, ...(action === "ends" && endsTs !== undefined && { endsTs }), ...(action === "lent" && { lent }), actor: opts.actor ?? cliActor() });
  return changed;
}

export const endsSchema = z.strictObject({ username: z.string().min(1).max(256), endsTs: z.number().int().nullable() });
/** `null` takes the end away. */
export function setAccountEnd(workspace: string, { username, endsTs }: z.infer<typeof endsSchema>, opts: UsersMutationOptions): Promise<UserRecord> {
  return changeAccount(workspace, username, endsTs === null ? "ends-never" : "ends", opts, ({ endsTs: _endsTs, ...user }) => {
    if (endsTs === null) return user;
    assertEndDay(endsTs);
    return { ...user, endsTs };
  });
}

export const lendSchema = z.union([
  z.strictObject({ username: z.string().min(1).max(256), roles: z.array(userRoleSchema).min(1), untilTs: z.number().int(), for: z.string().min(1).max(256).optional() }),
  z.strictObject({ username: z.string().min(1).max(256), end: z.literal(true) })
]);
/** Gives `username` more rights until a day, or takes them back. The person uses them under their own name. */
export function lendRights(workspace: string, input: z.infer<typeof lendSchema>, opts: UsersMutationOptions): Promise<UserRecord> {
  if ("end" in input) {
    return changeAccount(workspace, input.username, "lent-end", opts, ({ lent, ...user }) => {
      if (!lent) throw no(409, "NOTHING_LENT", `${user.username} answers for nobody.`);
      return user;
    });
  }
  return changeAccount(workspace, input.username, "lent", opts, (user, users) => {
    if (input.roles.includes("OWNER")) throw no(400, "OWNER_NOT_LENT", "The right of an owner cannot be lent.");
    if (!input.roles.every(role => LENDABLE.includes(role))) throw no(400, "ROLE_NOT_LENT", "Choose Approver, Auditor or Operator.");
    assertEndDay(input.untilTs);
    const now = asItCounts(user), away = input.for === undefined ? undefined : users.find(one => sameName(one, input.for!));
    if (now.ended) throw no(409, "ACCOUNT_ENDED", `The account of ${user.username} has ended. Choose a new day for it first.`);
    if (input.for !== undefined && (!away || away.status !== "ACTIVE")) throw no(404, "NO_ACCOUNT", "There is no such account here.");
    if (away === user) throw no(400, "SAME_PERSON", "Choose somebody else.");
    if (now.lent && now.lent.for !== away?.username) throw no(409, "ANSWERS_ALREADY", `${user.username} answers for ${now.lent.for ?? "somebody"} already. End that first.`);
    const roles = user.roles.includes("OWNER") ? [] : input.roles.filter(role => !user.roles.includes(role));
    if (!roles.length) throw no(409, "RIGHT_THERE", `${user.username} has this right already.`);
    return { ...user, lent: { roles: [...new Set(roles)], untilTs: input.untilTs, ...(away && { for: away.username }) } };
  });
}

/** What the page reads back: the stored rights and, apart from them, what is lent. */
const shown = ({ username, roles, endsTs, lent }: UserRecord) => ({ username, roles, endsTs: endsTs ?? null, lent: lent ?? null });
export async function changeEnd(ctx: SigningRequest, input: z.infer<typeof endsSchema>, mayWrite: () => boolean) {
  return shown(await setAccountEnd(ctx.workspace, input, ownerChange(ctx, mayWrite)));
}
export async function changeLent(ctx: SigningRequest, input: z.infer<typeof lendSchema>, mayWrite: () => boolean) {
  return shown(await lendRights(ctx.workspace, input, ownerChange(ctx, mayWrite)));
}

/** For the terminal: `2027-01-08` is the end of that day on this computer. */
export async function lendCli(input: { workspace: string; username: string; roles: UserRole[]; until?: string; for?: string; end: boolean }): Promise<UserRecord> {
  if (!input.end && (!input.roles.length || input.until === undefined)) throw no(400, "DAY_NEEDED", "Name a role and a day, for example --role approver --until 2027-01-08.");
  return lendRights(input.workspace, input.end ? { username: input.username, end: true }
    : { username: input.username, roles: input.roles, untilTs: endOfDay(input.until!), ...(input.for !== undefined && { for: input.for }) }, { actor: cliActor() });
}
