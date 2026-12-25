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
    help: "How the AI works in a new chat with a folder. You can choose another way for each message. A chat in the terminal takes Plan first and Ask before everything from here. “Small changes without a question” is a yes for one chat, so you give it in the chat and it is not in this list.",
    find: "plan first only read ask before everything mode way", page: true, takesEffect: "chat",
    control: { kind: "choice", values: { usual: "Ask as usual", plan: "Plan first, change nothing", read: "Only read", "ask-all": "Ask before everything" }, default: "usual" }
  },
  "chat.questions": {
    group: "chat", title: "The AI may ask me questions",
    help: "When an AI that works in a folder needs a decision, it asks you in the chat and waits for your next message. Off: it decides by itself or asks in its answer.",
    find: "ask question choice decision", pro: true, takesEffect: "chat",
    control: { kind: "switch", default: true }
  }
} as const satisfies Record<string, Setting>;
