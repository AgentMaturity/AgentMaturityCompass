import type { Setting } from "../settingTypes.js";

export const TERMINAL_SETTINGS = {
  "terminal.notice": {
    group: "computer", title: "Tell me when an answer is done",
    help: "For the chat in a terminal: after a long answer, and when AMC asks you something. Some terminals show no message.",
    find: "terminal bell sound tone notification title window", pro: true, takesEffect: "chat",
    control: { kind: "choice", values: { tone: "With a tone", message: "With a message", off: "Not at all" }, default: "tone" }
  },
  "terminal.screen-reader": {
    group: "computer", title: "Plain lines for a screen reader",
    help: "The chat in a terminal then writes only finished lines. No sign turns, no tone comes, and a change says added or removed.",
    find: "terminal accessibility voiceover nvda jaws blind spinner animation", pro: true, takesEffect: "chat",
    control: { kind: "switch", default: false }
  },
  "terminal.colour": {
    group: "computer", title: "Colours in the terminal", help: "With Never, AMC writes without colours. NO_COLOR and --no-color do the same for one command.",
    find: "terminal color no-color monochrome ansi", pro: true, takesEffect: "now",
    control: { kind: "choice", values: { terminal: "As the terminal does", never: "Never" }, default: "terminal" }
  },
  "terminal.vim": {
    group: "keys", title: "Vim keys in the terminal", help: "In the message box of amc chat. Esc leaves the writing and i writes again. In the chat itself: /keys vim",
    find: "vi editor modal normal insert mode", pro: true, takesEffect: "now",
    control: { kind: "switch", default: false }
  },
  "terminal.keys": {
    group: "keys", title: "Keys in the terminal",
    help: "Other keys for amc chat, when your terminal needs the first ones itself. The names are line, search, editor, thinking and picture, one on each line, for example search=ctrl+f. In the chat itself: /keys",
    find: "shortcut hotkey keybinding key binding remap tmux ctrl", pro: true, takesEffect: "now",
    control: { kind: "map", most: 10, longest: 20, default: {} }
  },
  "terminal.menu": {
    group: "computer", title: "Start with a chat", help: "The command amc alone opens a chat. Off shows the score of the folder in its place.",
    find: "terminal front door start menu no-menu", pro: true, takesEffect: "now",
    control: { kind: "switch", default: true }
  }
} as const satisfies Record<string, Setting>;
