import { MOST_STEPS, USUAL_STEPS } from "../../agent/answerSteps.js";
import { TURN_GUARD_DEFAULTS } from "../../agent/turnGuards.js";
import type { Setting } from "../settingTypes.js";

export const LIMIT_SETTINGS = {
  "chat.steps": {
    group: "chat", title: "Steps for one answer",
    help: "One step is one request to the AI, for example to read a file. At this number AMC stops, and you can press Go on.",
    careful: "More steps can cost more when you pay an AI by use.",
    find: "steps limit maximum turns long answer task", pro: true, chat: true, takesEffect: "chat",
    control: { kind: "number", min: 1, max: MOST_STEPS, default: USUAL_STEPS }
  },
  "chat.stop-usd": {
    group: "chat", title: "Stop a chat at a price",
    help: "AMC estimates the cost of this chat using the prices it knows. It stops after the step that reaches this amount. You can press Go on.",
    careful: "It is an estimate and not a bill. The last step can cost more than what was left.",
    find: "budget dollars money cost limit price spend", pro: true, chat: true, takesEffect: "chat",
    control: { kind: "number", min: 0.1, max: 1_000, step: 0.01, unit: "dollars", default: null }
  },
  "chat.stop-tokens": {
    group: "chat", title: "Stop a chat at a number of tokens",
    help: "AMC counts tokens sent and received over the whole chat. It stops after the step that reaches this number.",
    find: "budget tokens limit goal", pro: true, chat: true, takesEffect: "chat",
    control: { kind: "number", min: 10_000, max: 1_000_000_000, unit: "tokens", default: null }
  },
  "chat.max-tokens": {
    group: "chat", title: "How long one answer may get",
    help: "At this length the answer stops, and you can press Go on. The most that the AI can write counts when it is smaller.",
    careful: "Thinking counts too, so an AI that thinks hard can use up a short length before it answers. A long answer can cost more when you pay an AI by use.",
    find: "maximum output tokens length long short answer pages", pro: true, chat: true, takesEffect: "chat",
    control: { kind: "choice", values: { auto: "AMC chooses", short: "About 3 pages", medium: "About 10 pages", longest: "As long as the AI can" }, default: "auto" }
  },
  "chat.shorten": {
    group: "chat", title: "When AMC shortens a long chat",
    help: "Before the memory fills up, AMC asks the AI to shorten the older part of the chat. Your words and the record stay whole. Late keeps the last six steps word for word, other timings keep two.",
    careful: "Never: a long chat then ends when the memory is full. Early costs one more request sooner, and the AI forgets details sooner.",
    find: "compact compaction context window summary memory full", pro: true, chat: true, takesEffect: "chat",
    control: { kind: "choice", values: { early: "Early", normal: "Normal", late: "Late", never: "Never" }, default: "normal" }
  },
  "ai.memory-size": {
    group: "ai", title: "How much my own AIs can hold",
    help: "AMC takes the size from the lists of OpenRouter and Gemini. For another AI outside the AMC list, enter its name and token count on one line. For example, enter qwen3:8b = 32000.",
    careful: "With a number that is too large, a long chat ends with an error. Ollama holds what its own setting for the length of the context says.",
    find: "context window length tokens ollama lm studio local model size memory", pro: true, chat: true, takesEffect: "chat",
    control: { kind: "map", most: 50, longest: 8, between: [4_000, 10_000_000], default: {} }
  },
  "rules.repeats": {
    group: "rules", title: "Stop when the AI repeats the same step",
    help: "After so many equal steps in one answer, AMC stops it. You can press Go on. AMC never waits longer than 5 steps.",
    find: "repeat loop stuck same tool call guard", pro: true, chat: true, takesEffect: "chat",
    control: { kind: "number", min: 2, max: TURN_GUARD_DEFAULTS.repeatedCalls, default: TURN_GUARD_DEFAULTS.repeatedCalls }
  },
  "rules.refusals": {
    group: "rules", title: "Stop after so many refusals",
    help: "When you or a rule refused so many steps of one answer, AMC stops the answer. AMC never waits longer than 5 refusals.",
    find: "denied refused denials guard limit", pro: true, chat: true, takesEffect: "chat",
    control: { kind: "number", min: 1, max: TURN_GUARD_DEFAULTS.denials, default: TURN_GUARD_DEFAULTS.denials }
  },
  "limit.month-usd": {
    group: "ai", title: "My limit for a month",
    help: "AMC estimates what your chats, your pictures and the searches with a key cost in this workspace each month using the prices it knows. At this amount it stops new requests. Answers already running can finish.",
    careful: "It is an estimate and not a bill. It counts for your own chats, pictures and searches. The limits of the workspace stay.",
    find: "budget dollars money cost limit month monthly price spend", page: true, takesEffect: "now",
    control: { kind: "number", min: 1, max: 100_000, step: 0.01, unit: "dollars", default: null }
  },
  "limit.notice": {
    group: "messages", title: "Tell me before a limit",
    help: "AMC warns you once a day as you approach a daily limit. It also warns you once when a chat nears its cost limit.",
    find: "budget warning quota percent usage notice", pro: true, page: true, takesEffect: "now",
    control: { kind: "choice", values: { 50: "At 50 percent", 80: "At 80 percent", 95: "At 95 percent", never: "Never" }, default: "80" }
  },
  "look.memory": {
    group: "look", title: "Ring for the memory of the AI",
    help: "The ring under the message box shows how full the memory of the AI is. Press it to see what fills it.",
    find: "context window usage full tokens ring", pro: true, page: true, takesEffect: "now",
    control: { kind: "choice", values: { always: "Always", half: "From half full", never: "Never" }, default: "half" }
  }
} as const satisfies Record<string, Setting>;
