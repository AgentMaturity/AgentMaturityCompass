import { instructionLines } from "../../cli-instructions-commands.js";
import type { ChatCommand } from "./command.js";

export const instructions: ChatCommand = {
  name: "instructions",
  also: ["context-files"],
  group: "files",
  description: "Show what this folder tells the AI",
  run: async (_, chat) => { for (const line of instructionLines(chat.workspace)) chat.say(line); }
};
