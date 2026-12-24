import { ANSWER_STYLES } from "../../prompt/answerStyles.js";
import type { Setting } from "../settingTypes.js";

export const TOLD_SETTINGS = {
  "chat.style": {
    group: "told", title: "How it answers",
    help: "Choose the way of answering that you like, or write your own on the page About you. An agent that you built, Claude Code and Codex keep their own instruction.",
    find: "output style tone length concise verbose explanatory learning formal personality", chat: true, takesEffect: "chat",
    control: { kind: "choice", values: { normal: "Normal", short: "Short", thorough: "Thorough", explains: "Explains", teaches: "Teaches me", formal: "Formal", asks: "Asks back", own: "My own" }, default: "normal" },
    reads: ANSWER_STYLES
  },
  "chat.about-me": {
    group: "told", title: "Use what AMC knows about me",
    help: "Off: the AI gets no line, no text and no way of your own from About you. The rules of a folder and the way it answers stay. When you switch it off in a chat that goes on, older answers can still repeat your lines.",
    find: "private memory personalization forget incognito without me", chat: true, takesEffect: "chat",
    control: { kind: "switch", default: true }
  }
} as const satisfies Record<string, Setting>;
