import type { Setting } from "../settingTypes.js";

/** How an AI works in a chat with a folder. */
export const WORK_SETTINGS = {
  "chat.questions": {
    group: "chat", title: "The AI may ask me questions",
    help: "When an AI that works in a folder needs a decision, it asks you in the chat and waits for your next message. Off: it decides by itself or asks in its answer.",
    find: "ask question choice decision", takesEffect: "chat",
    control: { kind: "switch", default: true }
  }
} as const satisfies Record<string, Setting>;
