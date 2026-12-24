import { togglePlanMode } from "../nativeChatPlanMode.js";
import type { ChatCommand } from "./command.js";

export const plan: ChatCommand = {
  name: "plan",
  description: "Turn plan mode on or off from the next task: the agent can only read and hands you a plan.",
  async run(_, { say, error, change, own }) {
    const next = togglePlanMode(own.plan.on, own.plan.refusal);
    change({ plan: next.on });
    (next.refused ? error : say)(next.message);
  }
};
