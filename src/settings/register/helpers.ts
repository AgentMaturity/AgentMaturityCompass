import type { Setting } from "../settingTypes.js";

export const HELPER_SETTINGS = {
  "chat.helpers": {
    group: "helpers", title: "May use helpers",
    help: "The AI may send out other AIs that read and search in your folder, several at once.",
    careful: "Each one asks the AI by itself, and that costs extra.",
    find: "helper subagent subagents agent agents delegate parallel team", chat: true, takesEffect: "chat",
    control: { kind: "switch", default: false }
  },
  "chat.helpers.may": {
    group: "helpers", title: "Helpers may", help: "What a helper can do in your folder.",
    careful: "A helper that may do more asks you wherever the chat asks. One helper at a time changes files.",
    find: "helper subagent write edit files commands permission", pro: true, chat: true, takesEffect: "chat",
    control: { kind: "choice", values: { read: "Only read", chat: "Do what this chat may do, with the same questions" }, default: "read" }
  },
  "chat.helpers.effort": {
    group: "helpers", title: "How hard helpers think", help: "Less is quicker and costs less. More can help when a helper checks something.",
    find: "helper subagent effort thinking reasoning level", pro: true, chat: true, takesEffect: "chat",
    control: { kind: "choice", values: { chat: "Like the chat", off: "No thinking", low: "A little", medium: "Medium", high: "Hard", xhigh: "Very hard", max: "As hard as it can" }, default: "chat" }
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
