/**
 * A person can let the words of their closed chats go by themselves (the setting list.words-go-after, docs/CHATS.md).
 * AMC then does what "Delete the words" does, with the same refusals, for chats that the person closed for good and did not pin.
 */
import { realpathSync } from "node:fs";
import { listVerifiedUsers } from "../auth/authApi.js";
import { settingsOf } from "../settings/settingsStore.js";
import { browserPerson } from "../you/aboutYouPerson.js";
import { cannotSign, deleteChatWords, earlierParts } from "./nativeTaskDelete.js";
import { NativeTaskDescriptors, type NativeTaskDescriptor } from "./nativeTaskDescriptors.js";
import { chatMarks } from "./nativeTaskLocalData.js";
import { NativeTaskServiceError } from "./nativeTaskTypes.js";

const DAY = 86_400_000, LOOK_EVERY = 30 * 60_000;
const MOST_AT_ONCE = 10;

/** The chats that this account began in the browser and whose words are there. */
export const chatsOfPerson = (descriptors: NativeTaskDescriptors, userId: string): NativeTaskDescriptor[] =>
  descriptors.list(true).filter(chat => browserPerson(chat.principalId) === userId && chat.wordsDeletedAt === undefined);

/** Refused chats by number, with the time until which AMC leaves them alone. */
const later = new Map<string, number>();

/** Whether a chat has to wait: a pin can come, a rule can change, so AMC looks again right before each one. */
function due(workspace: string, userId: string, descriptors: NativeTaskDescriptors): NativeTaskDescriptor[] {
  const { get, problem } = settingsOf(userId), after = Number(get("list.words-go-after"));
  const { marks, problem: noMarks } = chatMarks(userId);
  // Without the person's own files nobody knows what they want kept.
  if (problem !== null || noMarks !== null || !Number.isInteger(after)) return [];
  const before = Date.now() - after * DAY;
  return chatsOfPerson(descriptors, userId).filter(chat => chat.archivedAt !== undefined && chat.archivedAt < before
    && chat.continuedBy === undefined && !marks[chat.taskId]?.pinned && (later.get(chat.taskId) ?? 0) < Date.now());
}

async function look(workspace: string, allowed: () => boolean): Promise<void> {
  if (!allowed() || cannotSign(workspace)) return;
  const descriptors = new NativeTaskDescriptors(workspace), people = listVerifiedUsers(workspace).users.filter(user => user.status === "ACTIVE");
  for (const { userId } of people) {
    for (const { taskId, agentId } of due(workspace, userId, descriptors).slice(0, MOST_AT_ONCE)) {
      const chat = due(workspace, userId, descriptors).find(one => one.taskId === taskId);
      if (!chat?.sessionId || !allowed()) continue;
      const earlier = earlierParts(chatsOfPerson(descriptors, userId), taskId);
      try { await deleteChatWords(workspace, { number: taskId, agentId, sessionId: chat.sessionId, earlier }, { account: userId, descriptors }); }
      catch (error) {
        if (!(error instanceof NativeTaskServiceError)) throw error;
        later.set(taskId, Date.now() + DAY); // Held, kept by a rule, or part of a piece of work. The page says why when the person asks.
      }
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
