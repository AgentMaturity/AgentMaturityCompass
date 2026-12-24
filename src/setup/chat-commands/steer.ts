import type { ChatCommand } from "./command.js";

export const steer: ChatCommand = {
  name: "steer",
  group: "chat",
  words: "<words>",
  pro: true,
  description: "Say something while the AI works",
  run: async (_, chat) => { chat.error("Steering needs a running task. Type /steer followed by your message while the task is working."); }
};
