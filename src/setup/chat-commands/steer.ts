import type { ChatCommand } from "./command.js";

export const steer: ChatCommand = {
  name: "steer",
  group: "chat",
  words: "<words>",
  pro: true,
  description: "Say something while the AI works",
  // While the AI works, the chat hears this name itself (nativeInteractiveSession.ts). It does the same as Enter.
  run: async (_, chat) => { chat.error("The AI is not working now. Write your message without /steer."); }
};
