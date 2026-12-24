import { instructionLines } from "../../cli-instructions-commands.js";
import type { ChatCommand } from "./command.js";

export const instructions: ChatCommand = {
  name: "instructions",
  description: "Show what this folder tells the AI, and which files count.",
  run: async (_, chat) => { for (const line of instructionLines(chat.workspace)) chat.log(line); }
};
