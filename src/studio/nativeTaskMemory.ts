/** What the box "memory" of a chat asks for: what fills the memory of the AI, and the words of one short form. */
import { redactSdkText } from "../sdk/amcEvidence.js";
import { memoryParts, shortFormWords } from "../session/memoryParts.js";
import { authenticatedHistory } from "./nativeTaskProjection.js";
import { NativeTaskServiceError } from "./nativeTaskTypes.js";

/** `short`: the row of a short form. The caller has checked whose chat this is. */
export function readChatMemory(workspace: string, sessionId: string, agentId: string, short: string | null) {
  let history: ReturnType<typeof authenticatedHistory>;
  try {
    history = authenticatedHistory(workspace, sessionId, agentId);
    if (short === null) return { parts: memoryParts(workspace, history.stored, history.events) };
  } catch { throw new NativeTaskServiceError("EVIDENCE_UNAVAILABLE", 409, "AMC could not check this chat, so it does not say what fills the memory. Try again."); }
  const words = shortFormWords(workspace, history.events, short);
  if (words === null) throw new NativeTaskServiceError("SHORT_FORM_UNKNOWN", 404, "AMC could not read this short form. An owner may have taken its words away.");
  return { words: redactSdkText(words) };
}
