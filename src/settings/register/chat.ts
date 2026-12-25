import type { Setting } from "../settingTypes.js";

export const CHAT_SETTINGS = {
  "chat.effort": {
    group: "chat", title: "How hard the AI thinks",
    help: "More thinking can help with hard questions. It takes longer and can cost more. An AI without the level you choose works as it does by itself.",
    find: "effort thinking reasoning level depth", chat: true, takesEffect: "chat",
    control: { kind: "choice", values: { auto: "The AI decides", off: "No thinking", low: "A little", medium: "Medium", high: "Hard", xhigh: "Very hard", max: "As hard as it can" }, default: "auto" }
  }
} as const satisfies Record<string, Setting>;
