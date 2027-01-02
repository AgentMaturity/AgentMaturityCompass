import type { Setting } from "../settingTypes.js";

/** How an AI works in a chat with a folder. */
export const WORK_SETTINGS = {
  "start.folder": {
    group: "chat", title: "New chats begin with my folder",
    help: "The AI may use the folder of this workspace from the first message. It asks you before it changes something. You can take the folder away in each chat.",
    find: "folder files workspace start", page: true, takesEffect: "chat",
    control: { kind: "switch", default: false }
  },
  "start.way": {
    group: "chat", title: "Way of working in new chats",
    help: "Choose how the AI works with a folder, or change it for one message. The terminal also uses Plan first and Ask before everything. Only the chat itself can ask you to allow small changes without a question.",
    find: "plan first only read ask before everything mode way", page: true, takesEffect: "chat",
    control: { kind: "choice", values: { usual: "Ask as usual", plan: "Plan first, change nothing", read: "Only read", "ask-all": "Ask before everything" }, default: "usual" }
  },
  "chat.questions": {
    group: "chat", title: "The AI may ask me questions",
    help: "An AI working in a folder can ask for a decision and wait for your next message. Turn this off to let it decide or ask in its answer.",
    find: "ask question choice decision", pro: true, takesEffect: "chat",
    control: { kind: "switch", default: true }
  }
} as const satisfies Record<string, Setting>;
