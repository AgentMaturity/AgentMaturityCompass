/** "Use it" under a short form: it takes the place of the older part in the memory of the AI. The caller has checked whose chat this is and stopped its program. */
import { placedReason } from "../session/memoryParts.js";
import { FEWEST_ANSWERS, shortenParts } from "../session/shortenParts.js";
import { snapshotReleasedSession, withReleasedNativeWriter } from "../session/sessionCompactionWorkflow.js";
import type { TrustContext } from "../trust/trustContext.js";
import type { NativeTaskProjection } from "./nativeTaskProjection.js";
import { NativeTaskServiceError } from "./nativeTaskTypes.js";

const refuse = (code: string, words: string): never => { throw new NativeTaskServiceError(code, 409, words); };

/** What can be said before the program of the chat is stopped. True: this short form is in its place already. */
export function assertShortForm({ messages, ending, memory }: NativeTaskProjection, message: number): boolean {
  if (message !== [...messages.values()].filter(number => number !== null).at(-1)) refuse("CHAT_WENT_ON", "The chat went on. Shorten it again.");
  if (memory.placed === message) return true;
  if (ending !== "complete") refuse("SHORT_FORM_UNFINISHED", "This answer did not come to its end, so it cannot be the short form. Shorten the chat again.");
  if (message - 1 - (memory.placed ?? 0) < FEWEST_ANSWERS) refuse("NOT_MUCH_TO_SHORTEN", "There is not much to shorten yet.");
  return false;
}

export function placeShortForm(workspace: string, sessionId: string, { messages }: NativeTaskProjection, message: number, trust: TrustContext): void {
  const wish = [...messages].find(([, number]) => number === message)![0];
  try {
    const { rows, head, record, entries, interrupted, backend } = snapshotReleasedSession(workspace, sessionId, trust);
    if (backend !== "sqlite") refuse("SHORTEN_UNSUPPORTED", "The record of this workspace has a form in which AMC cannot shorten a chat. Go on in a new chat.");
    if (record.ended_ts !== null || record.session_seal_sig !== null) refuse("TASK_CLOSED", "This chat is closed, so it cannot be shortened. Start a new chat to go on.");
    if (interrupted || !entries.slice(entries.findIndex(({ originEventId }) => originEventId === wish) + 1).some(({ role, kind }) => role === "assistant" && kind === "text"))
      refuse("SHORT_FORM_UNFINISHED", "This answer did not come to its end, so it cannot be the short form. Shorten the chat again.");
    const pieces = shortenParts(entries, rows, wish)
      ?? refuse("WORDS_GONE", "The oldest words of this chat are gone already. Go on in a new chat.");
    if (pieces.length === 0) refuse("NOT_MUCH_TO_SHORTEN", "There is not much to shorten yet.");
    // ponytail: AMC checks the whole chat again for each piece. Check once for all of them when chats with hundreds of questions are slow here.
    withReleasedNativeWriter(workspace, sessionId, rows, head.id, "nothing was shortened", service => {
      pieces.forEach((originEventIds, index) => service.dropSurfaceRange({ originEventIds, reason: placedReason(message, index + 1, pieces.length) }));
    });
  } catch (error) {
    if (error instanceof NativeTaskServiceError) throw error;
    throw new NativeTaskServiceError("SHORTEN_FAILED", 409, "AMC could not put the short form in its place. Nothing of the chat is lost. Try again.");
  }
}
