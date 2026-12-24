import type { Setting } from "../settingTypes.js";

export const KEY_SETTINGS = {
  "keys.send": {
    group: "keys", title: "What Enter does",
    help: "In the message field of a chat. When Enter sends only one line, longer text needs Cmd or Ctrl with Enter. Shift and Enter always starts a new line.",
    find: "enter return send submit newline new line shortcut", page: true, takesEffect: "now",
    control: { kind: "choice", values: { enter: "Sends", short: "Sends one line", mod: "Starts a new line" }, default: "enter" }
  },
  "keys.while-busy": {
    group: "keys", title: "What Enter does while the AI works",
    help: "Your message can wait for the answer, or go into the running work of a chat with a folder. Cmd or Ctrl with Enter does the other one once, with Shift too when that sends already.",
    find: "queue steer send enter interrupt", pro: true, page: true, takesEffect: "now",
    control: { kind: "choice", values: { after: "After this answer", now: "Into the running work" }, default: "after" }
  },
  "keys.spelling": {
    group: "keys", title: "Mark spelling mistakes",
    help: "In the message field of a chat. Your browser makes the marks. Some browsers can send text away to check it. That is a choice in the browser.",
    find: "spell check spellcheck spelling red line underline typo correct", page: true, takesEffect: "now", pro: true,
    control: { kind: "choice", values: { computer: "Like your browser", on: "On", off: "Off" }, default: "computer" }
  },
  "keys.own": {
    group: "keys", title: "Shortcuts",
    help: "Give an action other keys, or none. A terminal writes all your own keys at once, for example with: amc settings set keys.own new-chat=mod+shift+y",
    find: "shortcut hotkey keybinding key binding keyboard change remap", page: true, takesEffect: "now", pro: true,
    control: { kind: "map", most: 40, longest: 40, default: {} }
  }
} as const satisfies Record<string, Setting>;
