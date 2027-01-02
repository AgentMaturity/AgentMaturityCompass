import type { ChatCommand } from "./command.js";

export const queue: ChatCommand = {
  name: "queue",
  group: "chat",
  pro: true,
  whileWorking: true,
  description: "Show the messages that wait",
  run: async (_, { say, log, own }) => {
    const waiting = own.waiting();
    if (waiting.length === 0) { say("No message waits."); return; }
    waiting.forEach((words, at) => { log(`${at + 1}. ${words}`); });
    say("The up arrow in an empty box takes the last one back.");
  }
};
