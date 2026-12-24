import { questionNumber, toldInSession } from "../../cli-told-commands.js";
import { toldLines } from "../../prompt/told/toldText.js";
import { escapeTerminalControls } from "../../utils/terminalEscape.js";
import type { ChatCommand } from "./command.js";

export const told: ChatCommand = {
  name: "told",
  description: "Show what the AI was told for the last answer. /told 2 shows it for your second question.",
  async run(words, chat) {
    if (chat.sessionId === null) throw new Error("Ask a question first. Then AMC can show what the AI was told.");
    const one = await toldInSession(chat.workspace, chat.sessionId, questionNumber(words.trim()));
    for (const line of toldLines(one, false)) chat.log(escapeTerminalControls(line));
    chat.log(escapeTerminalControls(`To read the words, in another terminal: amc told ${chat.sessionId} --turn ${one.message} --words`));
  }
};
