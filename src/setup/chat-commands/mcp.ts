import type { ChatCommand } from "./command.js";

export const mcp: ChatCommand = {
  name: "mcp",
  group: "tools",
  pro: true,
  whileWorking: true,
  description: "Show the tool servers of the last answer",
  run: async (_, { log, own }) => { own.servers().forEach(line => log(line)); }
};
