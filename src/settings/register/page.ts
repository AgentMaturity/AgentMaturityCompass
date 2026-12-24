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
  "keys.while-busy": {
    group: "keys", title: "What Enter does while the AI works",
    help: "Your message can wait for the answer, or go into the running work. That works only in a chat with a folder. Cmd or Ctrl with Enter does the other one once.",
    find: "queue steer send enter interrupt", pro: true, page: true, takesEffect: "now",
    control: { kind: "choice", values: { after: "After this answer", now: "Into the running work" }, default: "after" }
  }
} as const satisfies Record<string, Setting>;
