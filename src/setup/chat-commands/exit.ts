import type { ChatCommand } from "./command.js";

export const exit: ChatCommand = {
  name: "exit",
  also: ["quit"],
  group: "chat",
  description: "Leave. The chat is kept",
  run: async (words, { own, say }) => {
    if (/^(?:exit|quit)$/i.test(words)) say(`“${words}” alone leaves the chat. To send this word to the AI, write it in a sentence.`);
    own.leave();
  }
};
