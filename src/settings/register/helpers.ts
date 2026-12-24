import type { Setting } from "../settingTypes.js";

export const HELPER_SETTINGS = {
  "chat.helpers": {
    group: "helpers", title: "May use helpers",
    help: "The AI may send out other AIs that read and search in your folder, several at once.",
    careful: "Helpers only read. Each one asks the AI by itself, and that costs extra.",
    find: "helper subagent subagents agent agents delegate parallel team", chat: true, takesEffect: "chat",
    control: { kind: "switch", default: false }
  },
  "chat.helpers.at-once": {
    group: "helpers", title: "Helpers at the same time", help: "How many helpers of one chat may work at once.",
    find: "helper subagent parallel concurrency limit", pro: true, chat: true, takesEffect: "chat",
    control: { kind: "number", min: 1, max: 8, default: 3 }
  },
  "chat.helpers.minutes": {
    group: "helpers", title: "Minutes for each helper", help: "A helper that takes longer is stopped. It always ends before the time for the answer is over.",
    find: "helper subagent time limit timeout", pro: true, chat: true, takesEffect: "chat",
    control: { kind: "number", min: 1, max: 59, unit: "minutes", default: 5 }
  }
} as const satisfies Record<string, Setting>;
