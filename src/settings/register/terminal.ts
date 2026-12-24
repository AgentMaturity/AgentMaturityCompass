import type { Setting } from "../settingTypes.js";

export const TERMINAL_SETTINGS = {
  "terminal.notice": {
    group: "computer", title: "Tell me when an answer is done",
    help: "For the chat in a terminal: after a long answer, and when AMC asks you something. Some terminals show no message.",
    find: "terminal bell sound tone notification title window", takesEffect: "chat",
    control: { kind: "choice", values: { tone: "With a tone", message: "With a message", off: "Not at all" }, default: "tone" }
  }
} as const satisfies Record<string, Setting>;
