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
    help: "AMC adds up what a chat costs, by the prices that it knows, and stops after the step that reaches this number. You can press Go on.",
    careful: "It is an estimate and not a bill. The last step can cost more than what was left.",
    find: "budget dollars money cost limit price spend", pro: true, chat: true, takesEffect: "chat",
    control: { kind: "number", min: 0.1, max: 1_000, step: 0.01, unit: "dollars", default: null }
  },
  "chat.stop-tokens": {
    group: "chat", title: "Stop a chat at a number of tokens",
    help: "AMC counts what goes to the AI and what comes back, over the whole chat, and stops after the step that reaches this number.",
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
    help: "An AI can hold only so much. Before its memory is full, AMC asks it for a short form of the older part. Your own words and the record stay whole. Late keeps the newest 6 steps word for word, the others the newest 2.",
    careful: "Never: a long chat then ends when the memory is full. Early costs one more request sooner, and the AI forgets details sooner.",
    find: "compact compaction context window summary memory full", pro: true, chat: true, takesEffect: "chat",
    control: { kind: "choice", values: { early: "Early", normal: "Normal", late: "Late", never: "Never" }, default: "normal" }
  },
  "ai.memory-size": {
    group: "ai", title: "How much my own AIs can hold",
    help: "For an AI that AMC does not know, such as one in Ollama. Write its name and its number of tokens, one AI in a line: qwen3:8b = 32000",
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
    help: "AMC adds up what your chats and pictures in this workspace cost in a month, by the prices that it knows, and stops at this number. Answers that are running end first.",
    careful: "It is an estimate and not a bill. It counts for your own chats and pictures. The limits of the workspace stay.",
    find: "budget dollars money cost limit month monthly price spend", page: true, takesEffect: "now",
    control: { kind: "number", min: 1, max: 100_000, step: 0.01, unit: "dollars", default: null }
  },
  "limit.notice": {
    group: "messages", title: "Tell me before a limit",
    help: "AMC says once a day in the chat when a limit for the day is nearly used up, and once when a chat comes near its price.",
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
