import { renderCostLines } from "../nativeChatSummary.js";
import type { ChatCommand } from "./command.js";

export const cost: ChatCommand = {
  name: "cost",
  description: "Show tokens used and the estimated cost of this session.",
  run: async (_, chat) => { for (const line of renderCostLines(chat.summary)) chat.say(line); }
};
