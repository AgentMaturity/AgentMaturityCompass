import { renderCostLines } from "../nativeChatSummary.js";
import type { ChatCommand } from "./command.js";

export const cost: ChatCommand = {
  name: "cost",
  pro: true,
  also: ["usage", "stats"],
  group: "see",
  whileWorking: true,
  description: "Show the tokens used and what they cost",
  run: async (_, chat) => { for (const line of renderCostLines(chat.summary, chat.own.free())) chat.say(line); }
};
