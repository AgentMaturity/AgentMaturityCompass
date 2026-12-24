import type { Setting } from "../settingTypes.js";

export const TERMINAL_SETTINGS = {
  "terminal.notice": {
    group: "computer", title: "Tell me when an answer is done",
    help: "For the chat in a terminal: after a long answer, and when AMC asks you something. Some terminals show no message.",
    find: "terminal bell sound tone notification title window", takesEffect: "chat",
    control: { kind: "choice", values: { tone: "With a tone", message: "With a message", off: "Not at all" }, default: "tone" }
  },
  "terminal.screen-reader": {
    group: "computer", title: "Plain lines for a screen reader",
    help: "The chat in a terminal then writes only finished lines. No sign turns, no tone comes, and a change says added or removed.",
    find: "terminal accessibility voiceover nvda jaws blind spinner animation", takesEffect: "chat",
    control: { kind: "switch", default: false }
  },
  "terminal.colour": {
    group: "computer", title: "Colours in the terminal", help: "With Never, AMC writes without colours. NO_COLOR and --no-color do the same for one command.",
    find: "terminal color no-color monochrome ansi", pro: true, takesEffect: "now",
    control: { kind: "choice", values: { terminal: "As the terminal does", never: "Never" }, default: "terminal" }
  },
  "terminal.menu": {
    group: "computer", title: "Start with the menu", help: "The command amc alone opens a menu. Off shows the score of the folder in its place.",
    find: "terminal front door start no-menu", pro: true, takesEffect: "now",
    control: { kind: "switch", default: true }
  }
} as const satisfies Record<string, Setting>;
