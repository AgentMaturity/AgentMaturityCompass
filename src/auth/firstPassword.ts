/**
 * A password that another account made or reset (docs/RBAC.md). That person knows it, so a yes given with it could be
 * theirs. The signed list of accounts keeps a mark with their name, and while it stands a sign-in can do two things:
 * choose an own password, or sign out. verifyStoredSession in authApi.ts refuses everything else, for pages, programs and
 * the terminal alike.
 */
import { hashPassword, PasswordPolicyError, verifyPassword } from "./passwordHash.js";
import type { UserRecord } from "./userSchema.js";

/** What the check of a sign-in answers while the mark stands. */
export const OWN_PASSWORD_NEEDED = "own password needed";

type Account = Pick<UserRecord, "userId" | "username">;

/**
 * The account after `by` made or reset its password: marked, or without the mark when it was the own account. A change
 * that names nobody (a spare code, a terminal without a sign-in) leaves the mark as it is.
 */
export function passwordMadeBy({ passwordFrom, ...user }: UserRecord, by: Account | undefined): UserRecord {
  if (by?.userId === user.userId) return user;
  const from = by?.username ?? passwordFrom;
  return from === undefined ? user : { ...user, passwordFrom: from };
}

/** The account with a new password. The mark never goes for the very password that the other person knows. */
export function withNewPassword(user: UserRecord, password: string, by: Account | undefined): UserRecord {
  const next = passwordMadeBy(user, by);
  if (user.passwordFrom && !next.passwordFrom && verifyPassword(password, user.passwordHash)) throw new PasswordPolicyError(`${user.passwordFrom} knows this password. Choose another one.`);
  return { ...next, passwordHash: hashPassword(password, { username: user.username }), passwordChangedTs: Math.max(Date.now(), (user.passwordChangedTs ?? 0) + 1) };
}

/** The refusal for the person who signed in, and for a program that uses the sign-in. */
export const ownPasswordFirst = ({ username, passwordFrom = "Somebody else" }: Pick<UserRecord, "username" | "passwordFrom">) =>
  ({ code: "OWN_PASSWORD_FIRST", error: `Choose a password of your own first. ${passwordFrom} knows this one, so it does not count as yours.`, username, madeBy: passwordFrom });
/** The same at a terminal, with the way on. */
export const ownPasswordHere = (user: Pick<UserRecord, "username" | "passwordFrom">): string =>
  `${ownPasswordFirst(user).error} Sign in on the page of AMC, or type: amc user password ${user.username}`;
