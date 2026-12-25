import { escapeTerminalControls } from "../../tools/builtin/askUserTool.js";
import { createNativeInteractiveBookmark, listNativeInteractiveBookmarks, navigateNativeInteractiveBookmark } from "../nativeInteractiveBookmarks.js";
import type { ChatCommand } from "./command.js";

const number = /^[1-9][0-9]*$/;

export const bookmark: ChatCommand = {
  name: "bookmark",
  group: "chat",
  words: "[name]",
  pro: true,
  needsChat: true,
  description: "Name an answer to find it again",
  changes: true,
  async run(words, chat) {
    if (chat.sessionId === null || chat.copyWaits) throw new Error("This chat goes on in a copy with your next question. Ask it first.");
    const name = words || await chat.question("Name of the bookmark (Enter leaves): ");
    if (!name?.trim()) return;
    const turn = await chat.question("Which answer? Type its number, or press Enter for the last one: ");
    if (turn === null) return;
    if (turn.trim() && !number.test(turn.trim())) throw new Error("Type the number of an answer: 1 is the first one.");
    const saved = await createNativeInteractiveBookmark(chat.workspace, { name, sessionId: chat.sessionId, ...(turn.trim() ? { turn: Number(turn.trim()) } : {}) });
    chat.say(escapeTerminalControls(`Bookmark saved: ${saved.name}, at answer ${saved.turn} of this chat. /bookmarks lists them.`));
  }
};

export const bookmarks: ChatCommand = {
  name: "bookmarks",
  group: "chat",
  pro: true,
  description: "List your bookmarks and look at one",
  async run(_, chat) {
    const all = listNativeInteractiveBookmarks(chat.workspace);
    if (all.length === 0) { chat.say("There is no bookmark yet. /bookmark names an answer."); return; }
    all.forEach((one, at) => chat.say(escapeTerminalControls(`${at + 1}. ${one.name} · answer ${one.turn} · chat ${one.sessionId}`)));
    const choice = await chat.question("Look at which one? Type a number (Enter leaves): ");
    if (!choice?.trim()) return;
    const selected = number.test(choice.trim()) ? all[Number(choice.trim()) - 1] : undefined;
    if (!selected) throw new Error("This number is not in the list.");
    const target = navigateNativeInteractiveBookmark(chat.workspace, selected.name, selected);
    chat.log(escapeTerminalControls(`${target.bookmark.name} · answer ${target.bookmark.turn} · chat ${target.bookmark.sessionId}. AMC checked its record (${target.bookmark.sealEventHash}):`));
    for (const event of target.events) chat.log(escapeTerminalControls(`  ${event.event_type} · ${event.id} · ${event.event_hash}`));
    chat.say("Nothing was changed. /resume goes on with a chat.");
  }
};
