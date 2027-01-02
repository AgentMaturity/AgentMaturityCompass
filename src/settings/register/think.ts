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
  },
  "chat.retries": {
    group: "ai", title: "Try again when the service is busy",
    help: "Choose how often AMC tries again, or choose zero for no retries. If the AI stays silent, AMC retries at most once.",
    careful: "Each try can cost money.",
    find: "retry retries busy overloaded again attempts", chat: true, pro: true, takesEffect: "chat",
    control: { kind: "number", min: 0, max: 10, unit: "times", default: 5 }
  },
  "chat.longest-pause": {
    group: "ai", title: "Longest pause before the next try",
    help: "A busy service can say how long to wait. AMC waits that long, but never longer than this.",
    find: "retry delay pause busy wait seconds", chat: true, pro: true, takesEffect: "chat",
    control: { kind: "number", min: 10, max: 300, unit: "seconds", default: 60 }
  },
  "chat.cache": {
    group: "ai", title: "Keep the beginning of a chat ready",
    help: "Every question sends the whole chat again. Claude keeps the beginning ready for 5 minutes, or for an hour when you choose Longer. Some older GPT models keep it for a day.",
    careful: "Claude: keeping it for an hour costs twice the usual price once. Each further question then pays a tenth or less for these words.",
    find: "cache caching retention cost money long chat", chat: true, pro: true, takesEffect: "chat",
    control: { kind: "choice", values: { usual: "As usual", longer: "Longer" }, default: "usual" }
  },
  "ai.effort": {
    group: "ai", title: "A level of thinking for each AI",
    help: "One line for each AI. In new chats with it, this level counts before your usual one. The last line for an AI wins.",
    careful: "A line looks like this: openai/gpt-6.3-astra high.",
    find: "effort level thinking model each", pro: true, page: true, takesEffect: "chat",
    control: { kind: "list", most: 64, longest: 200, default: [],
      line: { shape: "^[a-z0-9-]+/\\S+ (?:auto|off|low|medium|high|xhigh|max)$", example: "openai/gpt-6.3-astra high" } }
  }
} as const satisfies Record<string, Setting>;
