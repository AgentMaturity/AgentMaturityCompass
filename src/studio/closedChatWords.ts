/**
 * A person can let the words of their closed chats go by themselves (the setting list.words-go-after, docs/CHATS.md).
 * AMC then does what "Delete the words" does, with the same refusals, for chats that the person closed for good.
 */
import { realpathSync } from "node:fs";
import { listVerifiedUsers } from "../auth/authApi.js";
import { settingsOf } from "../settings/settingsStore.js";
import { browserPerson } from "../you/aboutYouPerson.js";
import { cannotSign, deleteChatWords, earlierParts } from "./nativeTaskDelete.js";
import { NativeTaskDescriptors, type NativeTaskDescriptor } from "./nativeTaskDescriptors.js";

const DAY = 86_400_000, LOOK_EVERY = 30 * 60_000;
const MOST_AT_ONCE = 10;

/** The chats that this account began in the browser and whose words are there. */
export const chatsOfPerson = (descriptors: NativeTaskDescriptors, userId: string): NativeTaskDescriptor[] =>
  descriptors.list(true).filter(chat => browserPerson(chat.principalId) === userId && chat.wordsDeletedAt === undefined);

/** Refused chats by number, with the time until which AMC leaves them alone. */
const later = new Map<string, number>();

/** The chats whose time is over. The person can change the setting meanwhile, so AMC looks again right before each one. */
function due(workspace: string, userId: string, descriptors: NativeTaskDescriptors): NativeTaskDescriptor[] {
  const { get, problem } = settingsOf(userId), after = Number(get("list.words-go-after"));
  // Without the person's own file nobody knows what they want kept.
  if (problem !== null || !Number.isInteger(after)) return [];
  const before = Date.now() - after * DAY;
  // The page offers no deletion for a trial either: it belongs to the check of an agent.
  return chatsOfPerson(descriptors, userId).filter(chat => chat.archivedAt !== undefined && chat.archivedAt < before
    && !chat.trial && !chat.demo && chat.continuedBy === undefined && (later.get(chat.taskId) ?? 0) < Date.now());
}

async function look(workspace: string, allowed: () => boolean): Promise<void> {
  if (!allowed() || cannotSign(workspace)) return;
  const descriptors = new NativeTaskDescriptors(workspace);
  // The chats name everybody, also people whose account a host keeps. Of the accounts here only the active ones count.
  const ended = new Set(listVerifiedUsers(workspace).users.filter(user => user.status !== "ACTIVE").map(user => user.userId));
  const people = new Set(descriptors.list(true).flatMap(chat => browserPerson(chat.principalId) ?? []));
  for (const userId of people) {
    if (ended.has(userId)) continue;
    for (const { taskId, agentId } of due(workspace, userId, descriptors).slice(0, MOST_AT_ONCE)) {
      const chat = due(workspace, userId, descriptors).find(one => one.taskId === taskId);
      if (!chat?.sessionId || !allowed()) continue;
      const earlier = earlierParts(chatsOfPerson(descriptors, userId), taskId);
      try { await deleteChatWords(workspace, { number: taskId, agentId, sessionId: chat.sessionId, earlier }, { account: userId, descriptors }); }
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
