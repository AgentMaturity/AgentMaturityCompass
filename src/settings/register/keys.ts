import type { Setting } from "../settingTypes.js";

export const KEY_SETTINGS = {
  "keys.send": {
    group: "keys", title: "What Enter does",
    help: "In the message field of a chat. When Enter sends only one line, longer text needs Cmd or Ctrl with Enter. Shift and Enter always starts a new line.",
    find: "enter return send submit newline new line shortcut", page: true, takesEffect: "now",
    control: { kind: "choice", values: { enter: "Sends", short: "Sends one line", mod: "Starts a new line" }, default: "enter" }
  }
} as const satisfies Record<string, Setting>;
