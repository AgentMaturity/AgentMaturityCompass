import type { Setting } from "../settingTypes.js";

/** How the AI of a chat thinks and answers, beside the level (chat.ts). src/settings/chat/answers.ts says what each one does. */
export const THINK_SETTINGS = {
  "chat.summary": {
    group: "ai", title: "Ask for a summary of the thinking",
    help: "Claude and Gemini write a few lines about what they thought. GPT does it only when you choose Always.",
    careful: "OpenAI gives summaries only to organisations that it has checked. Until then it refuses the question.",
    find: "summary thinking reasoning thoughts", chat: true, pro: true, takesEffect: "chat",
    control: { kind: "choice", values: { usual: "As usual", always: "Always", never: "Never" }, default: "usual" }
  },
  "chat.patience": {
    group: "ai", title: "How long AMC waits when an AI is silent",
    help: "Some AIs say nothing for minutes. After this time AMC asks once more, so the longest wait is twice as long.",
    careful: "The time limit for the whole answer still counts.",
    find: "timeout patience silent slow wait minutes", chat: true, pro: true, takesEffect: "chat",
    control: { kind: "choice", values: { auto: "AMC decides", "5": "5 minutes", "15": "15 minutes", "60": "60 minutes" }, default: "auto" }
  }
} as const satisfies Record<string, Setting>;
