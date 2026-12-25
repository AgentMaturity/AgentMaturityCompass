import { hasWords } from "../nativeChatHistory.js";
import { listChats, renderChatRow, renderNativeInteractiveSession, type NativeChatRow } from "../nativeInteractiveNavigation.js";
import { isPrivateChat, PRIVATE_COPY } from "../nativeChatOpening.js";
import type { ChatCommand, ChatCommandView } from "./command.js";

/** A number of the list, words of a name, or a list to choose from. Null when the person takes nothing. */
async function find(words: string, rows: readonly NativeChatRow[], { say, pick }: ChatCommandView): Promise<NativeChatRow | null> {
  const numbered = /^[1-9][0-9]*$/.test(words) ? rows[Number(words) - 1] : undefined;
  if (numbered !== undefined) return numbered;
  const id = words.toLowerCase(), byId = /^[0-9a-z-]{4,}$/.test(id) ? rows.filter(row => row.chat.sessionId.toLowerCase().startsWith(id)) : [];
  const found = words === "" ? rows : byId.length > 0 ? byId : rows.filter(row => row.name !== null && hasWords(row.name, words));
  if (found.length === 0) { say(rows.every(row => row.name === null) ? "AMC shows no words of these chats here, so it cannot look for one. /resume shows the list, and a number of the list works." : "No chat has these words."); return null; }
  if (found.length === 1 && words !== "") return found[0]!;
  const taken = await pick("Go on with which chat?", found.map(row => ({ name: renderChatRow(row), value: row })));
  if (taken === null) say("Nothing was changed.");
  return taken;
}

export const resume: ChatCommand = {
  name: "resume",
  also: ["sessions", "continue"],
  group: "chat",
  words: "[words]",
  description: "Go on with an earlier chat",
  async run(words, chat) {
    const { workspace, agentId, log, say, question, own } = chat, rows = listChats(workspace, agentId);
    if (rows.length === 0) { say("There is no earlier chat in this folder."); return; }
    if (words === "all") {
      rows.forEach((row, at) => { log(`${at + 1}. ${renderChatRow(row)}`); log(`   ${renderNativeInteractiveSession(row.chat)}`); });
      return;
    }
    const row = await find(words, rows, chat);
    if (row === null) return;
    const { sessionId, state } = row.chat;
    if (sessionId === chat.sessionId && !chat.copyWaits) { say("You are in this chat already."); return; }
    if (isPrivateChat(workspace, sessionId)) { say(PRIVATE_COPY); return; }
    const copy = state === "active" || state === "sealed";
    if (copy) {
      say(state === "active" ? "This chat is open in another window. Close it there, or go on in a copy of it here." : "This chat is closed for good. A copy of it can go on.");
      if ((await question("Make a copy? Type y (Enter cancels): "))?.trim().toLowerCase() !== "y") { say("Nothing was changed."); return; }
    }
    await own.open(row, copy);
  }
};
