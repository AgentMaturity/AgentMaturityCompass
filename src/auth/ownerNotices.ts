/**
 * What a person reads the next time: somebody else set a password, an owner was made or taken away in a terminal, or
 * somebody who is not an owner linked a phone or lost the second step. An
 * entry is part of the signed list of accounts, so it is saved in the same write as the change it speaks of. It stays
 * until everybody it names in `unread` has read it or is switched off.
 */
import { z } from "zod";
import type { UserChangeActor } from "./userAudit.js";
import type { OwnerNotice, UserRecord, UsersFile } from "./userSchema.js";

/** `seen` holds the times of the notices that stood on the page. */
export const noticesReadSchema = z.object({ seen: z.array(z.number().int()) }).strict();

/** A notice as its reader gets it: without who else still has to read it. */
export type ShownNotice = Omit<OwnerNotice, "unread" | "userId">;

const isOwner = (user: UserRecord | undefined): boolean => user?.status === "ACTIVE" && user.roles.includes("OWNER");

/** Without accounts that are switched off, and without entries that nobody has left to read.
 * ponytail: no limit on their number, because each one stands for a change that somebody still has to hear about. */
function withoutDone({ ownerNotices = [], ...file }: UsersFile): UsersFile {
  const active = new Set(file.users.filter(user => user.status === "ACTIVE").map(user => user.userId));
  const left = ownerNotices.map(notice => ({ ...notice, unread: notice.unread.filter(id => active.has(id)) })).filter(notice => notice.unread.length > 0);
  return left.length > 0 ? { ...file, ownerNotices: left } : file;
}

/** The list to sign: `after`, and what the change from `before` has to say to people who did not make it themselves. */
export function withOwnerNotices(before: UsersFile | null, after: UsersFile, actor: UserChangeActor | undefined): UsersFile {
  if (!before || !actor) return withoutDone(after);
  const by = actor.kind === "session" ? actor : actor.kind === "cli" ? actor.by : undefined;
  const readers = before.users.filter(isOwner).map(user => user.userId);
  const ts = Math.max(after.updatedTs, ...(before.ownerNotices ?? []).map(notice => notice.ts + 1));
  const added = after.users.flatMap((user): OwnerNotice[] => {
    const was = before.users.find(row => row.userId === user.userId);
    // An owner who works on the Users page is signed in with a phone, and the record names that owner. A terminal knows no name.
    const kind = actor.kind === "cli" && isOwner(user) !== isOwner(was) ? isOwner(user) ? "new-owner" : "owner-gone"
      : was && was.passwordChangedTs !== user.passwordChangedTs && by?.userId !== user.userId ? "new-password"
      : was && !was.secondStep && user.secondStep && !isOwner(user) && !isOwner(was) ? "phone-linked" : was?.secondStep && !user.secondStep ? "step-off" : null;
    if (!kind) return [];
    // Whose password or second step it was reads it too, whatever the role.
    const unread = [...new Set(kind === "new-password" || kind === "step-off" ? [...readers, user.userId] : readers)].filter(id => id !== by?.userId);
    return [{ kind, ts, userId: user.userId, username: user.username, ...("osUser" in actor && { osUser: actor.osUser }), ...(by && { by: by.username }),
      ...(actor.kind === "spare-code" && { codesLeft: actor.codesLeft }), unread }];
  });
  return withoutDone({ ...after, ownerNotices: [...(after.ownerNotices ?? []), ...added] });
}

/** What this person has not read yet, newest first. */
export function unreadNotices(file: UsersFile, userId: string): ShownNotice[] {
  return (file.ownerNotices ?? []).filter(notice => notice.unread.includes(userId)).sort((a, b) => b.ts - a.ts)
    .map(({ unread: _unread, userId: _userId, ...shown }) => shown);
}

/** The list after this person has read the entries of these times, or null when there is nothing to take out. */
export function withNoticesRead(file: UsersFile, userId: string, seen: readonly number[]): UsersFile | null {
  const read = (notice: OwnerNotice): boolean => seen.includes(notice.ts) && notice.unread.includes(userId);
  if (!file.ownerNotices?.some(read)) return null;
  return withoutDone({ ...file, updatedTs: Date.now(), ownerNotices: file.ownerNotices.map(notice => read(notice) ? { ...notice, unread: notice.unread.filter(id => id !== userId) } : notice) });
}
