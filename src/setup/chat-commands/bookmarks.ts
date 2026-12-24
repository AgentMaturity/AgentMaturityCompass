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
    const name = words || await chat.question("Bookmark name (blank cancels): ");
    if (!name?.trim()) return;
    const turn = await chat.question("Sealed turn number (blank selects latest sealed turn): ");
    if (turn === null) return;
    if (turn.trim() && !number.test(turn.trim())) throw new Error("Choose a positive sealed turn number.");
    const saved = await createNativeInteractiveBookmark(chat.workspace, { name, sessionId: chat.sessionId, ...(turn.trim() ? { turn: Number(turn.trim()) } : {}) });
    chat.log(escapeTerminalControls(`Bookmark saved: ${saved.name} · session ${saved.sessionId} · turn ${saved.turn} · seal ${saved.sealEventHash}`));
  }
};

export const bookmarks: ChatCommand = {
  name: "bookmarks",
  group: "chat",
  pro: true,
  description: "List your bookmarks and look at one",
  async run(_, chat) {
    const all = listNativeInteractiveBookmarks(chat.workspace);
    chat.log("Signed bookmarks (target evidence checked on navigation; no writer acquired):");
    all.forEach((one, at) => chat.log(escapeTerminalControls(`${at + 1}. ${one.name} · session ${one.sessionId} · turn ${one.turn}`)));
    if (!all.length) return;
    const choice = await chat.question("Bookmark number to inspect (blank cancels): ");
    if (!choice?.trim()) return;
    const selected = number.test(choice.trim()) ? all[Number(choice.trim()) - 1] : undefined;
    if (!selected) throw new Error("Choose a listed bookmark number.");
    const target = navigateNativeInteractiveBookmark(chat.workspace, selected.name, selected);
    chat.log(escapeTerminalControls(`Verified bookmark: ${target.bookmark.name} · session ${target.bookmark.sessionId} · turn ${target.bookmark.turn} · seal ${target.bookmark.sealEventHash}`));
    for (const event of target.events) chat.log(escapeTerminalControls(`  ${event.event_type} · ${event.id} · ${event.event_hash}`));
    chat.log("Bookmark inspection complete; no writer acquired. Use /resume to select a session for a new task.");
  }
};
