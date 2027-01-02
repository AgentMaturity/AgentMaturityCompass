/** What the AI was told in a chat of the browser. A chat that went on as a copy is one chat for the person, so AMC looks for the answer in the older ones too. */
import { chatUnreadable, ToldError, toldInTurn, type Told } from "../prompt/told/toldInTurn.js";
import type { NativeTaskDescriptor } from "../studio/nativeTaskDescriptors.js";
import { AboutYouError } from "./aboutYouStore.js";
import { ownChat } from "./aboutYouUsed.js";

function chatOf(workspace: string, principalId: string, chat: string): NativeTaskDescriptor {
  try { return ownChat(workspace, principalId, chat); } catch (error) {
    throw error instanceof AboutYouError && error.code !== "CHAT_UNREADABLE" ? new ToldError(error.code, error.statusCode, error.message) : chatUnreadable();
  }
}

export async function toldInChat(workspace: string, principalId: string, chat: string, message: number): Promise<Told> {
  let at = chatOf(workspace, principalId, chat);
  // A record names one that was there before it, so this ends. The limit is for a file somebody made by hand.
  for (let step = 0; step < 1000 && at.sessionId !== null; step++) {
    const told = await toldInTurn(workspace, { sessionId: at.sessionId, agentId: at.agentId }, message);
    if (told === "nothing") throw new ToldError("NOTHING_TOLD", 404, "AMC asked no AI for this answer.");
    if (told !== "copied") return told;
    if (at.forkedFrom === undefined) break;
    try { at = chatOf(workspace, principalId, at.forkedFrom.taskId); } catch (error) {
      if (error instanceof ToldError && error.statusCode === 404) break;
      throw error;
    }
  }
  throw new ToldError("OLDER_CHAT", 404, "AMC copied this answer from an older chat and does not find that chat any more. So it cannot say what the AI was told.");
}
