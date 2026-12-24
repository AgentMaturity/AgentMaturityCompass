import type { ChatCommand } from "./command.js";

export const exit: ChatCommand = {
  name: "exit",
  also: ["quit"],
  group: "chat",
  description: "Leave. The chat is kept",
  run: async (_, { own }) => { own.leave(); }
};
