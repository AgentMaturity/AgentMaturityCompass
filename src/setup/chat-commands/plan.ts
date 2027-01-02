import { togglePlanMode } from "../nativeChatPlanMode.js";
import type { ChatCommand } from "./command.js";

export const plan: ChatCommand = {
  name: "plan",
  group: "ai",
  words: "[task]",
  pro: true,
  description: "Plan first, change nothing: on or off",
  async run(words, { say, error, change, own }) {
    // With words it stays on or goes on, and the words are the task.
    if (words !== "" && own.plan.refusal === null) { change({ plan: true }); return words; }
    const next = togglePlanMode(own.plan.on, own.plan.refusal);
    change({ plan: next.on });
    (next.refused ? error : say)(next.message);
  }
};
