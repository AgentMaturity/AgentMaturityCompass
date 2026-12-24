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
  /** HP-40 (D3): the printed name on electronic signatures; absent means the username is printed. */
  fullName: z.string().min(1).max(256).optional(),
  /** A phone is linked, and the sign-in asks for its six numbers (secondStep.ts). An owner always needs them. An older AMC drops this field when it saves the list. */
  secondStep: z.boolean().optional()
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
  hours: z.number().int().min(1).max(24).optional(),
  /** Everybody needs a second step. Absent: only owners, and people who linked a phone. */
  secondStep: z.boolean().optional()
});
export type SignInRule = z.infer<typeof signInRuleSchema>;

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
}): UserRecord {
  const username = normalizeUsername(input.username);
  assertNewUsername(username);
  return userRecordSchema.parse({
    userId: randomUUID(),
    username,
    roles: input.roles,
    passwordHash: input.passwordHash,
    createdTs: Date.now(),
    status: "ACTIVE",
    ...(input.fullName === undefined ? {} : { fullName: input.fullName.trim() })
  });
}
