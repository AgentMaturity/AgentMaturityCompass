import { searchChats, type SaidHits } from "../../studio/nativeTaskSearch.js";
import { holdsAnswer } from "../nativeChatCopies.js";
import { hasWords, seesEveryChat } from "../nativeChatHistory.js";
import { namedChats, renderChatRow, renderNativeInteractiveSession, type NativeChatRow } from "../nativeInteractiveNavigation.js";
import { isPrivateChat, PRIVATE_COPY } from "../nativeChatOpening.js";
import type { ChatCommand, ChatCommandView } from "./command.js";

/** The chats in which the person or the AI said these words, each with the place. Null when there is none, or the person takes none. */
async function findSaid(words: string, rows: readonly NativeChatRow[], { workspace, say, pick, own }: ChatCommandView): Promise<NativeChatRow | null> {
  const chats = rows.map(({ chat: { sessionId } }) => ({ number: sessionId, sessionId })), hits: SaidHits["hits"][number][] = [];
  let after: string | undefined, unread = 0;
  do {
    const part = await own.until("Looking in your chats", searchChats(workspace, chats, words, { after }));
    if (part === null) return null; // Esc
    hits.push(...part.hits); unread += part.unread; after = part.after ?? undefined;
  } while (after !== undefined);
  if (unread > 0) say(`AMC could not read the words of ${unread === 1 ? "1 chat" : `${unread} chats`}.`);
  if (hits.length === 0) { say("No chat has these words, in its name or in what was said."); return null; }
  return pick("These words were said here. Go on with which chat?", hits.map(({ number, line }) => { const value = rows.find(row => row.chat.sessionId === number)!; return { name: `${value.name ?? "Chat without words to show"} · ${line}`, value }; }));
}

/** A number of the list, words of a name or words that were said, or a list to choose from. Null when the person takes nothing. */
async function find(words: string, rows: readonly NativeChatRow[], chat: ChatCommandView): Promise<NativeChatRow | null> {
  const numbered = /^[1-9][0-9]*$/.test(words) ? rows[Number(words) - 1] : undefined;
  if (numbered !== undefined) return numbered;
  const id = words.toLowerCase(), byId = /^[0-9a-z-]{4,}$/.test(id) ? rows.filter(row => row.chat.sessionId.toLowerCase().startsWith(id)) : [];
  const found = words === "" ? rows.filter(({ goneOn }) => !goneOn) : byId.length > 0 ? byId : rows.filter(row => row.name !== null && hasWords(row.name, words));
  if (found.length === 1 && words !== "") return found[0]!;
  // Without the words of the chats (several people here, and this one is no owner) AMC does not look into them either.
  if (found.length === 0 && !seesEveryChat(chat.workspace)) { chat.say("AMC shows no words of these chats here, so it cannot look for one. /resume shows the list, and a number of the list works."); return null; }
  const taken = found.length === 0 ? await findSaid(words, rows, chat) : await chat.pick("Go on with which chat?", found.map(row => ({ name: renderChatRow(row), value: row })));
  if (taken === null) chat.say("Nothing was changed.");
  return taken;
}

export const resume: ChatCommand = {
  name: "resume",
  also: ["sessions", "continue"],
  group: "chat",
  words: "[words]",
  description: "Go on with an earlier chat",
  async run(words, chat) {
    const { workspace, agentId, log, say, question, own } = chat, rows = namedChats(workspace, agentId);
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
    if (copy && !holdsAnswer(workspace, sessionId)) { say(state === "active" ? "This chat is open in another window, and its first answer is not finished. So there is nothing to copy yet." : "This chat has no finished answer, so there is nothing to copy."); return; }
    if (copy) {
      say(state === "active" ? "This chat is open in another window. Close it there, or go on in a copy of it here." : "This chat is closed for good. A copy of it can go on.");
      if ((await question("Make a copy? Type y (Enter cancels): "))?.trim().toLowerCase() !== "y") { say("Nothing was changed."); return; }
    }
    await own.open(row, copy);
  }
};
