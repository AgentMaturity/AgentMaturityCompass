import { questionNumber, toldInSession } from "../../cli-told-commands.js";
import { toldLines } from "../../prompt/told/toldText.js";
import { escapeTerminalControls } from "../../utils/terminalEscape.js";
import type { ChatCommand } from "./command.js";

export const told: ChatCommand = {
  name: "told",
  pro: true,
  group: "see",
  words: "[number]",
  needsChat: true,
  description: "Show what the AI was told",
  async run(words, chat) {
    const one = await toldInSession(chat.workspace, chat.sessionId!, questionNumber(words.trim()));
    for (const line of toldLines(one, false)) chat.say(escapeTerminalControls(line));
    chat.log(escapeTerminalControls(`To read the words, in another terminal: amc told ${chat.sessionId} --turn ${one.message} --words`));
  }
};
