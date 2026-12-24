import { renderCostLines } from "../nativeChatSummary.js";
import type { ChatCommand } from "./command.js";

export const cost: ChatCommand = {
  name: "cost",
  also: ["usage"],
  group: "see",
  description: "Show the tokens used and what they cost",
  run: async (_, chat) => { for (const line of renderCostLines(chat.summary)) chat.say(line); }
};
