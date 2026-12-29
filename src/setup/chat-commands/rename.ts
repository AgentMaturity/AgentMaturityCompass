import { listChats, nameStays, renameChat } from "../../session/chatRows.js";
import { escapeTerminalControls } from "../../utils/terminalEscape.js";
import type { ChatCommand } from "./command.js";

/** The same name as with `amc session rename`: /resume, the lists in the shell and the page show it. The empty name "" brings back the first words. */
export const rename: ChatCommand = {
  name: "rename",
  group: "chat",
  words: "[name]",
  needsChat: true,
  changes: true,
  description: "Give this chat a name",
  async run(words, { workspace, agentId, sessionId, copyWaits, question, say }) {
    if (copyWaits) throw new Error("This chat goes on in a copy with your next question. Ask it first, then name the copy.");
    const name = (words || await question('Name of this chat (Enter changes nothing, "" brings back its first words): '))?.trim();
    if (!name) { say("Nothing was changed."); return; }
    const list = listChats(workspace, agentId), row = list.rows.find(chat => chat.sessionId === sessionId);
    if (row === undefined) throw new Error(list.notes[0] ?? "AMC does not find this chat in your list, so it cannot name it.");
    say(`This chat is now called: “${escapeTerminalControls(renameChat(workspace, list, row, name === '""' ? "" : name))}”`);
    const stays = nameStays(workspace, row);
    if (stays) say(stays);
  }
};
