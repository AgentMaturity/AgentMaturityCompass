import type { Setting } from "../settingTypes.js";

export const CODE_SETTINGS = {
  "code.commit-line": {
    group: "tools", title: "Line in your commits",
    help: "AMC puts this line at the end of every commit that you make here. It may say that an AI helped. Empty means no line.",
    find: "git commit message co-authored attribution trailer signature", pro: true, takesEffect: "now",
    control: { kind: "text", longest: 200, default: "" }
  },
  "code.commit-record": {
    group: "tools", title: "Number of the chat in your commits",
    help: "On adds the number of the chat to every commit that you make here. With the number you find the signed record.",
    careful: "Everybody who can read the commit sees the number, but not the chat.",
    find: "git commit message session record trailer", pro: true, takesEffect: "now",
    control: { kind: "switch", default: false }
  }
} as const satisfies Record<string, Setting>;
