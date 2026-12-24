import type { Setting } from "../settingTypes.js";

/** How a person reads and writes in the chat of the browser. */
export const PAGE_SETTINGS = {
  "look.code-colours": {
    group: "look", title: "Code in colours", help: "Words, texts and numbers of a program get colours of their own.",
    find: "syntax highlighting color colour programming", pro: true, page: true, takesEffect: "now",
    control: { kind: "switch", default: true }
  },
  "look.code-wrap": {
    group: "look", title: "Wrap long lines of code", help: "On breaks a long line at the edge. Off lets you move the code sideways. Every block of code has its own tick for this.",
    find: "word wrap line break", pro: true, page: true, takesEffect: "now",
    control: { kind: "switch", default: false }
  },
  "look.code-size": {
    group: "look", title: "Size of code", help: "How large the letters of code in an answer are.", find: "font size letters", pro: true, page: true, takesEffect: "now",
    control: { kind: "choice", values: { small: "Small", usual: "Usual", large: "Large" }, default: "usual" }
  },
  "look.code-letters": {
    group: "look", title: "Letters of code", help: "AMC brings letters for code. You can use the ones of your computer instead.", find: "font typeface monospace", pro: true, page: true, takesEffect: "now",
    control: { kind: "choice", values: { amc: "The ones of AMC", computer: "The ones of this computer" }, default: "amc" }
  },
  "look.line-time": {
    group: "look", title: "Time an answer took", help: "The line under an answer says how long it took, from your question to the end.", find: "duration seconds latency speed", pro: true, page: true, takesEffect: "now",
    control: { kind: "switch", default: true }
  },
  "look.line-cost": {
    group: "look", title: "Cost of an answer", help: "The line under an answer says what it cost, when AMC knows the price.", find: "price money dollars", pro: true, page: true, takesEffect: "now",
    control: { kind: "switch", default: true }
  },
  "look.steps": {
    group: "look", title: "How much of the work you see",
    help: "What stands above an answer. A step that failed or was not allowed always stands there. The record always keeps every step.",
    find: "tool calls verbose thinking reasoning details compact", pro: true, page: true, takesEffect: "now",
    control: { kind: "choice", values: { answer: "Only the answer", short: "Short steps", every: "Every step, and what the AI was thinking" }, default: "short" }
  },
  "look.follow": {
    group: "look", title: "While an answer is written",
    help: "What the page does when new words come. When you scroll up, it stays where you read.",
    find: "auto scroll autoscroll jump newest", pro: true, page: true, takesEffect: "now",
    control: { kind: "choice", values: { stay: "Stay at my question", follow: "Follow the new words" }, default: "stay" }
  },
  "look.voice": {
    group: "look", title: "Voice",
    help: "The name of the voice that reads an answer aloud. Empty takes the usual one of this computer. More at an answer has the list.",
    find: "read aloud speech listen speak", pro: true, page: true, takesEffect: "now",
    control: { kind: "text", longest: 120, default: "" }
  },
  "look.voice-speed": {
    group: "look", title: "Speed of the voice", help: "How fast an answer is read aloud. 1 is the usual speed.",
    find: "read aloud speech rate faster slower", pro: true, page: true, takesEffect: "now",
    control: { kind: "number", min: 0.5, max: 2, step: 0.1, default: 1 }
  },
  "start.questions": {
    group: "chat", title: "Your questions",
    help: "Questions that you keep in the chat, one on each line. Type / in an empty message to use one. A word in square brackets is a blank.",
    find: "prompt template snippet saved slash command placeholder", pro: true, takesEffect: "now",
    control: { kind: "list", most: 50, longest: 500, default: [] }
  },
  "keys.while-busy": {
    group: "keys", title: "What Enter does while the AI works",
    help: "Your message can wait for the answer, or go into the running work of a chat with a folder. Cmd or Ctrl with Enter does the other one once, with Shift too when that sends already.",
    find: "queue steer send enter interrupt", pro: true, page: true, takesEffect: "now",
    control: { kind: "choice", values: { after: "After this answer", now: "Into the running work" }, default: "after" }
  }
} as const satisfies Record<string, Setting>;
