import type { ChatCommand } from "./command.js";

export const steer: ChatCommand = {
  name: "steer",
  description: "Type /steer followed by a message while your task is running.",
  run: async (_, chat) => { chat.error("Steering needs a running task. Type /steer followed by your message while the task is working."); }
};
