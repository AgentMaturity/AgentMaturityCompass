import type { ChatCommand } from "./command.js";

export const edit: ChatCommand = {
  name: "edit",
  also: ["editor"],
  group: "chat",
  pro: true,
  words: "[words]",
  description: "Write the message in your own editor",
  run: (words, { own }) => own.write(words)
};
