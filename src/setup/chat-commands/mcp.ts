import type { ChatCommand } from "./command.js";

export const mcp: ChatCommand = {
  name: "mcp",
  description: "Show the last mounted MCP receipt and tool grants.",
  run: async (_, { log, own }) => { own.servers().forEach(line => log(line)); }
};
