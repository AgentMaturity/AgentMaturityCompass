import { togglePlanMode } from "../nativeChatPlanMode.js";
import type { ChatCommand } from "./command.js";

export const plan: ChatCommand = {
  name: "plan",
  group: "ai",
  pro: true,
  description: "Plan first, change nothing: on or off",
  async run(_, { say, error, change, own }) {
    const next = togglePlanMode(own.plan.on, own.plan.refusal);
    change({ plan: next.on });
    (next.refused ? error : say)(next.message);
  }
};
