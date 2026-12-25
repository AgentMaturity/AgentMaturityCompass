import { escapeTerminalControls } from "../../utils/terminalEscape.js";
import { whereItStands } from "../whereItStands.js";
import type { ChatCommand } from "./command.js";

/** The same words as on the page (src/console/assets/chat/stands.js). */
const MORE = "What happened here? In at most five short lines: what I wanted, what is done, and what is still open.";

export const recap: ChatCommand = {
  name: "recap",
  group: "see",
  words: "[more]",
  needsChat: true,
  description: "Where the work stands",
  async run(words, chat) {
    if (words.trim() === "more") return MORE;
    if (words.trim() !== "") throw new Error("Type /recap, or /recap more to ask the AI.");
    chat.say(escapeTerminalControls(whereItStands(chat.workspace, chat.sessionId!)?.line ?? "AMC cannot show the words of this chat here."));
    return chat.say("AMC read this in the record and asked no AI. /recap more asks the AI for more.");
  }
};
