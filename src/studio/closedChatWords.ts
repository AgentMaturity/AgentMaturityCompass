/**
 * A person can let the words of their closed chats go by themselves (the setting list.words-go-after, docs/CHATS.md).
 * AMC then does what "Delete the words" does, with the same refusals, for chats that the person closed for good.
 * A private chat needs no setting: only "End it" closes one, and its words go then (nativeTaskPrivate.ts).
 */
import { realpathSync } from "node:fs";
import { activeUserRecord, listVerifiedUsers } from "../auth/authApi.js";
import { settingsOf } from "../settings/settingsStore.js";
import { browserPerson } from "../you/aboutYouPerson.js";
import { cannotSign, deleteChatWords, earlierParts } from "./nativeTaskDelete.js";
import { NativeTaskDescriptors, type NativeTaskDescriptor } from "./nativeTaskDescriptors.js";
import { isPrivate } from "./nativeTaskPrivate.js";

const DAY = 86_400_000, LOOK_EVERY = 10 * 60_000;
/** The page closes a private chat and then deletes its words. When nobody waited for the second part, AMC does it after this time. */
const PAGE_IS_GONE = 5 * 60_000;
const MOST_AT_ONCE = 10;

/** The chats that this account began in the browser, here or through a host, and whose words are there. */
export const chatsOfPerson = (descriptors: NativeTaskDescriptors, userId: string): NativeTaskDescriptor[] =>
  descriptors.list(true).filter(chat => browserPerson(chat.principalId) === userId && chat.wordsDeletedAt === undefined);

/** Refused chats by number, with the time until which AMC leaves them alone. */
const later = new Map<string, number>();

/**
 * The chats that go by themselves belong to an account of this AMC. The accounts of a host are not in the list of accounts
 * here, so AMC cannot know whether such an account still counts, and leaves its chats alone.
 */
const chatsOfAccount = (descriptors: NativeTaskDescriptors, userId: string): NativeTaskDescriptor[] =>
  chatsOfPerson(descriptors, userId).filter(chat => chat.principalId === `session:LOCAL_USER:${userId}`);

/** The chats whose time is over. The account can end and the person can change the setting meanwhile, so AMC looks again right before each one. */
function due(workspace: string, userId: string, descriptors: NativeTaskDescriptors): NativeTaskDescriptor[] {
  if (activeUserRecord(workspace, userId) === null) return [];
  const { get, problem } = settingsOf(userId), after = Number(get("list.words-go-after"));
  // Without the person's own file nobody knows what they want kept.
  const before = problem !== null || !Number.isInteger(after) || after < 1 ? 0 : Date.now() - after * DAY;
  // The page offers no deletion for a trial either: it belongs to the check of an agent.
  return chatsOfAccount(descriptors, userId).filter(chat => chat.archivedAt !== undefined && chat.archivedAt < (isPrivate(chat) ? Date.now() - PAGE_IS_GONE : before)
    && !chat.trial && !chat.demo && chat.continuedBy === undefined && (later.get(chat.taskId) ?? 0) < Date.now());
}

async function look(workspace: string, allowed: () => boolean): Promise<void> {
  if (!allowed() || cannotSign(workspace)) return;
  const descriptors = new NativeTaskDescriptors(workspace);
  // Only an account that is known to be active counts.
  for (const { userId } of listVerifiedUsers(workspace).users.filter(user => user.status === "ACTIVE")) {
    const still = (): void => { if (!allowed() || activeUserRecord(workspace, userId) === null) throw new Error("the account ended, or AMC shuts down"); };
    for (const { taskId, agentId } of due(workspace, userId, descriptors).slice(0, MOST_AT_ONCE)) {
      const chat = due(workspace, userId, descriptors).find(one => one.taskId === taskId);
      if (!chat?.sessionId || !allowed()) continue;
      const earlier = earlierParts(chatsOfAccount(descriptors, userId), taskId);
      try { await deleteChatWords(workspace, { number: taskId, agentId, sessionId: chat.sessionId, earlier }, { account: userId, descriptors, still }); }
      catch { later.set(taskId, Date.now() + DAY); } // Held, kept by a rule, or unreadable. The page says why when the person deletes it there.
    }
  }
}

/** While AMC runs. `allowed` is false while it only reads or shuts down. The result ends it. */
export function watchClosedChats(folder: string, allowed: () => boolean): () => void {
  const workspace = realpathSync(folder);
  let busy = false;
  const timer = setInterval(() => {
    if (busy) return;
    busy = true;
    // An unreadable list of accounts or chats: nothing is deleted, and the pages say what is wrong with it.
    look(workspace, allowed).catch(() => undefined).finally(() => { busy = false; });
  }, LOOK_EVERY);
  timer.unref();
  return () => clearInterval(timer);
}
