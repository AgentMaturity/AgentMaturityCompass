import { randomUUID } from "node:crypto";
import { z } from "zod";
import { USER_ROLES } from "./roles.js";

export const userRoleSchema = z.enum(USER_ROLES);
export const userStatusSchema = z.enum(["ACTIVE", "REVOKED"]);

export const userRecordSchema = z.object({
  userId: z.string().min(1),
  username: z.string().min(1),
  roles: z.array(userRoleSchema).min(1),
  passwordHash: z.string().min(1),
  createdTs: z.number().int(),
  status: userStatusSchema,
  /** Who created this user, when an authenticated principal did (P1-56). Absent or null means self-provisioned. */
  createdBy: z.object({ principalKey: z.string().min(1), admission: z.enum(["browser_csrf", "native_login_token"]) }).strict().nullable().optional(),
  /** The first person chose a name and became the owner. */
  namedTs: z.number().int().optional(),
  /** Set by `amc user password`: a session token carries the value it was minted under and stops verifying once it changes. */
  passwordChangedTs: z.number().int().optional(),
  /** The name of the person who made or reset this password for somebody else (firstPassword.ts). It goes when the person chooses an own one. An older AMC drops this field when it saves the list. */
  passwordFrom: z.string().min(1).optional(),
  /** HP-40 (D3): the printed name on electronic signatures; absent means the username is printed. */
  fullName: z.string().min(1).max(256).optional(),
  /** A phone is linked, and the sign-in asks for its six numbers (secondStep.ts). An owner always needs them. An older AMC drops this field when it saves the list. */
  secondStep: z.boolean().optional(),
  /** From this moment the account counts as switched off. An older AMC drops this field and the next when it saves the list. */
  endsTs: z.number().int().optional(),
  /** Rights beside the own ones until a moment, because somebody (`for`, a name for signing in) is away. Never those of an owner. */
  lent: z.object({ roles: z.array(userRoleSchema).min(1), untilTs: z.number().int(), for: z.string().min(1).optional() }).optional()
});

/** What other people read about a change of an account (ownerNotices.ts). `unread` holds the user ids that have not read it yet. */
const ownerNoticeSchema = z.object({
  /** new-password, new-owner, owner-gone, phone-linked or step-off. Plain text here, so a kind that a later version adds does not make the list unreadable. */
  kind: z.string().min(1),
  ts: z.number().int(),
  userId: z.string().min(1),
  username: z.string().min(1),
  osUser: z.string().optional(),
  by: z.string().optional(),
  codesLeft: z.number().int().optional(),
  unread: z.array(z.string().min(1))
});

/** What an owner decided about signing in with a password. An older AMC does not know it and drops it when it saves the list. */
const signInRuleSchema = z.object({
  /** At most so many hours. Absent: eight. */
  hours: z.number().int().min(1).max(720).optional(),
  /** Everybody needs a second step. Absent: only owners, and people who linked a phone. */
  secondStep: z.boolean().optional()
});
export type SignInRule = z.infer<typeof signInRuleSchema>;
export const signInHours = (rule?: SignInRule): number => rule?.hours ?? 8;

export const usersFileSchema = z.object({
  v: z.literal(1),
  updatedTs: z.number().int(),
  users: z.array(userRecordSchema),
  signIn: signInRuleSchema.optional(),
  ownerNotices: z.array(ownerNoticeSchema).optional()
});

export type UserStatus = z.infer<typeof userStatusSchema>;
export type UserRecord = z.infer<typeof userRecordSchema>;
export type UsersFile = z.infer<typeof usersFileSchema>;
/** An account as it counts now. `ownRoles` holds the stored roles while others are lent. */
export interface CountedUser extends UserRecord { ownRoles?: UserRecord["roles"]; ended?: true }
/** Only for reading: whoever saves the list takes the stored account, or a lent right would stay for good. */
export function asItCounts({ lent, ...user }: UserRecord, now = Date.now()): CountedUser {
  const ended = user.status === "ACTIVE" && user.endsTs !== undefined && user.endsTs <= now;
  return { ...user, ...(ended && { status: "REVOKED" as const, ended }),
    ...(lent && lent.untilTs > now && { lent, ownRoles: user.roles, roles: [...new Set([...user.roles, ...lent.roles.filter(role => role !== "OWNER")])] }) };
}
/** One of these always remains, so that the workspace never loses its last owner by a date. */
export const remainingOwner = (user: UserRecord): boolean => user.status === "ACTIVE" && user.roles.includes("OWNER") && user.endsTs === undefined;

export class EndDayError extends Error {
  constructor() { super("Choose a day within a year. Nothing was saved."); }
}
/** Up to the end of the day a year from now. */
export function assertEndDay(ts: number, now = Date.now()): void {
  if (!(ts > now && ts <= now + 367 * 86_400_000)) throw new EndDayError();
}
/** The last moment of a day such as 2027-01-08 on this computer. */
export function endOfDay(day: string): number {
  const [, year, month, date] = (/^(\d{4})-(\d{2})-(\d{2})$/.exec(day) ?? []).map(Number), end = new Date(year!, month! - 1, date, 23, 59, 59, 999);
  if (end.getMonth() !== month! - 1 || end.getDate() !== date) throw new Error("Type the day like this: 2027-01-08. Nothing was saved.");
  return end.getTime();
}
/** Whether a password alone is too little for this person. It reads the signed list and nothing else, so it also works while the vault is locked. */
export const needsSecondStep = (user: Pick<UserRecord, "roles" | "secondStep">, rule: SignInRule | undefined): boolean =>
  user.roles.includes("OWNER") || user.secondStep === true || rule?.secondStep === true;
export type OwnerNotice = z.infer<typeof ownerNoticeSchema>;

/**
 * C-17: a new username is 1 to 64 letters (any language, with their accents and vowel signs), digits, dots, dashes,
 * underscores or @; no spaces or markup. Checked and stored in NFC form, so "josé" typed either way is one name; bidi
 * and invisible characters (\p{Cf}) stay refused.
 */
const USERNAME = /^[\p{L}\p{M}\p{N}._@-]{1,64}$/u;
export class UsernamePolicyError extends Error {}
/** The form a username is stored and looked up in. */
export function normalizeUsername(username: string): string {
  return username.trim().normalize("NFC");
}
export function assertNewUsername(username: string): void {
  if (!USERNAME.test(username.normalize("NFC"))) throw new UsernamePolicyError("Username must be 1 to 64 letters, digits, dots, dashes, underscores or @, with no spaces.");
}

export function createUserRecord(input: {
  username: string;
  roles: Array<z.infer<typeof userRoleSchema>>;
  passwordHash: string;
  fullName?: string;
  endsTs?: number;
}): UserRecord {
  const username = normalizeUsername(input.username);
  assertNewUsername(username);
  if (input.endsTs !== undefined) assertEndDay(input.endsTs);
  return userRecordSchema.parse({
    userId: randomUUID(),
    username,
    roles: input.roles,
    passwordHash: input.passwordHash,
    createdTs: Date.now(),
    status: "ACTIVE",
    ...(input.fullName === undefined ? {} : { fullName: input.fullName.trim() }),
    ...(input.endsTs !== undefined && { endsTs: input.endsTs })
  });
}
