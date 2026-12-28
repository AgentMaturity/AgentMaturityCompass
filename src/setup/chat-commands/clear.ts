import type { ChatCommand } from "./command.js";

export const clear: ChatCommand = {
  name: "clear",
  also: ["new", "reset"],
  group: "chat",
  description: "Start a new chat. This one is kept",
  async run(_, chat) {
    if (process.stdout.isTTY && process.env.TERM !== "dumb") process.stdout.write("\x1b[2J\x1b[3J\x1b[H");
    const earlier = chat.sessionId;
    const programs = chat.change({ chat: null, folderCopy: true });
    chat.say(`Your next question starts a new chat.${earlier === null ? "" : ` The one before it is kept: /resume ${earlier}`}`);
    programs.forEach(chat.say);
  }
};
