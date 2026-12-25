import { vi } from "vitest";
import * as whole from "../../src/session/forkConversation.js";
import * as words from "../../src/session/forkWords.js";
import { SessionHistoryRefused } from "../../src/session/sessionHistoryReader.js";

/** Exercise terminal handling when neither the complete chat nor a text copy can be read. */
export async function withUnsupportedHistory<T>(run: () => Promise<T>): Promise<T> {
  const refuse = (): never => { throw new SessionHistoryRefused("UNSUPPORTED_FORMAT", "Unsupported chat format"); };
  const conversation = vi.spyOn(whole, "prepareForkConversation").mockImplementation(refuse);
  const text = vi.spyOn(words, "prepareForkWords").mockImplementation(refuse);
  try { return await run(); } finally { text.mockRestore(); conversation.mockRestore(); }
}
