import type { ChatCommand } from "./command.js";

export const clear: ChatCommand = {
  name: "clear",
  also: ["new"],
  group: "chat",
  description: "Start a new chat. This one is kept",
  async run(_, chat) {
    if (process.stdout.isTTY && process.env.TERM !== "dumb") process.stdout.write("\x1b[2J\x1b[3J\x1b[H");
    const earlier = chat.sessionId;
    chat.change({ chat: null });
    chat.say(`Cleared. Your next task starts a new conversation.${earlier === null ? "" : ` The earlier session is kept: ${earlier} (resume it with /resume).`}`);
  }
};
