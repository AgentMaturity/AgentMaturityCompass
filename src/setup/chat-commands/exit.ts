import type { ChatCommand } from "./command.js";

export const exit: ChatCommand = {
  name: "exit",
  description: "Leave chat and print continuation commands.",
  run: async (_, { own }) => { own.leave(); }
};
