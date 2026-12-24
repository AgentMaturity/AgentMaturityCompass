import { MOST_STEPS, USUAL_STEPS } from "../../agent/answerSteps.js";
import type { Setting } from "../settingTypes.js";

export const LIMIT_SETTINGS = {
  "chat.steps": {
    group: "chat", title: "Steps for one answer",
    help: "One step is one request to the AI, for example to read a file. At this number AMC stops, and you can press Go on.",
    careful: "More steps can cost more when you pay an AI by use.",
    find: "steps limit maximum turns long answer task", chat: true, takesEffect: "chat",
    control: { kind: "number", min: 1, max: MOST_STEPS, default: USUAL_STEPS }
  },
  "chat.shorten": {
    group: "chat", title: "When AMC shortens a long chat",
    help: "An AI can hold only so much. Before its memory is full, AMC asks it for a short form of the older part. Your own words and the record stay whole.",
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
  "look.memory": {
    group: "look", title: "Ring for the memory of the AI",
    help: "The ring under the message box shows how full the memory of the AI is. Press it to see what fills it.",
    find: "context window usage full tokens ring", page: true, takesEffect: "now",
    control: { kind: "choice", values: { always: "Always", half: "From half full", never: "Never" }, default: "half" }
  }
} as const satisfies Record<string, Setting>;
