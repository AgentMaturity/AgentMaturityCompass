import { LONGEST_COMMAND_MINUTES } from "../../agent/commandLimits.js";
import type { Setting } from "../settingTypes.js";

export const COMMAND_SETTINGS = {
  "chat.command-time": {
    group: "chat", title: "Longest time of a command",
    help: "AMC stops a command of the AI after this time. A command in the background, such as a server, has its own time.",
    careful: "With a short time, long tests or builds are stopped before they are done.",
    find: "timeout bash shell minutes slow build test limit", pro: true, chat: true, takesEffect: "chat",
    control: { kind: "number", min: 1, max: LONGEST_COMMAND_MINUTES, unit: "minutes", default: LONGEST_COMMAND_MINUTES }
  },
  "chat.command-output": {
    group: "chat", title: "How much of an output the AI sees",
    help: "AMC leaves out the middle of a longer output. Less can cost less when you pay an AI by use.",
    careful: "The AI can miss an error in the part that is left out.",
    find: "bash shell output tokens truncate cut kilobytes log", pro: true, chat: true, takesEffect: "chat",
    control: { kind: "choice", values: { 16: "Up to 16 KB", 32: "Up to 32 KB", 64: "Up to 64 KB" }, default: "64" }
  }
} as const satisfies Record<string, Setting>;
