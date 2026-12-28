import type { Setting } from "../settingTypes.js";

/** The look for a newer AMC (src/computer/newerVersion.ts). Nothing goes out by itself before a person chose "Once a week". */
export const NEWS_SETTINGS = {
  "news.version": {
    group: "computer", title: "Tell me about a new version",
    help: "For an owner. AMC looks at most once in seven days and says when a newer one is out. It installs nothing.",
    careful: "With Once a week, AMC asks github.com by itself. It says nothing about this computer.",
    find: "update upgrade newer release news check notice", page: true, takesEffect: "now",
    control: { kind: "choice", values: { ask: "Ask me once", weekly: "Once a week", never: "Never" }, default: "ask" }
  }
} as const satisfies Record<string, Setting>;
