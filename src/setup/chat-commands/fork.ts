import { escapeTerminalControls } from "../../utils/terminalEscape.js";
import type { ChatCommand } from "./command.js";
import { companyName } from "../../you/aboutYouCompanies.js";

export const fork: ChatCommand = {
  name: "fork",
  also: ["branch", "clone"],
  group: "chat",
  words: "[cancel]",
  needsChat: true,
  description: "Go on in a copy of this chat",
  changes: true,
  async run(words, chat) {
    if (words === "cancel") {
      if (!chat.copyWaits) { chat.say("No copy waits."); return; }
      chat.change({ copy: false });
      const ai = chat.provider === "stub" ? "made-up answers" : `${escapeTerminalControls(chat.model ?? "")} (${companyName(chat.provider)})`;
      chat.say(`There is no copy any more. Your next question ${chat.sessionId === null ? "starts a new chat" : "goes on in this chat"} with ${ai}.`);
      return;
    }
    chat.change({ copy: true });
    chat.say("Your next question goes on in a copy of this chat. This chat stays as it is. /fork cancel takes it back.");
  }
};
