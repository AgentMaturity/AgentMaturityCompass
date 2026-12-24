import type { Setting } from "../settingTypes.js";

/** How the AI of a chat thinks and answers, beside the level (chat.ts). src/settings/chat/answers.ts says what each one does. */
export const THINK_SETTINGS = {
  "chat.summary": {
    group: "ai", title: "Ask for a summary of the thinking",
    help: "Claude and Gemini write a few lines about what they thought. GPT does it only when you choose Always.",
    careful: "OpenAI gives summaries only to organisations that it has checked. Until then it refuses the question.",
    find: "summary thinking reasoning thoughts", chat: true, pro: true, takesEffect: "chat",
    control: { kind: "choice", values: { usual: "As usual", always: "Always", never: "Never" }, default: "usual" }
  }
} as const satisfies Record<string, Setting>;
