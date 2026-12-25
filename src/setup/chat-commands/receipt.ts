import { receiptOf } from "../nativeChatReceipt.js";
import { usageInWords } from "../nativeChatSummary.js";
import type { ChatCommand } from "./command.js";

export const receipt: ChatCommand = {
  name: "receipt",
  group: "see",
  pro: true,
  needsChat: true,
  description: "Say what the AI did and who said yes",
  async run(_, { workspace, sessionId, summary, say, own }) {
    say(receiptOf(workspace, sessionId!) ?? "The AI used no tools in this chat, so there is nothing to list.");
    if (summary !== null) say(`Used: ${usageInWords(summary.usage, own.free())}.`);
  }
};
