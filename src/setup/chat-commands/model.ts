import { escapeTerminalControls } from "../../tools/builtin/askUserTool.js";
import type { ChatCommand } from "./command.js";

export const model: ChatCommand = {
  name: "model",
  description: "Show the model; /model <name> uses another model from the next task.",
  async run(words, chat) {
    const now = `Model: ${chat.provider}/${chat.model}`;
    if (chat.provider === "stub") chat.say(`${now}, the stand-in model. It has no other models; start chat with a real provider to choose one.`);
    else if (words === "") chat.say(`${now}. To use another model of this provider from the next task: /model <name>.`);
    else {
      try { chat.change({ model: words }); }
      catch (error) { chat.error(escapeTerminalControls(error instanceof Error ? error.message : "That model cannot be used with this provider.")); }
    }
  }
};
