import type { ChatCommand } from "./command.js";

export const remember: ChatCommand = {
  name: "remember",
  also: ["memory"],
  group: "ai",
  words: "<words>",
  description: "Keep a sentence for every chat",
  changes: true,
  run: async (words, chat) => {
    if (words === "") { chat.say("Say what to remember, for example: /remember I work in Hamburg."); return; }
    const folder = chat.tools === "workspace";
    const wish = (await chat.question(`Keep it for every chat (e)${folder ? ", only in this folder (f)" : ""}, or not (n)? `))?.trim().toLowerCase();
    const command = wish === "e" ? ["me", "add", "--from-chat"] : folder && wish === "f" ? ["instructions", "add"] : null;
    if (command === null) { chat.say("Nothing is kept."); return; }
    const { stdout } = await chat.amc([...command, "--", words]); // a refusal stands on the screen already
    if (stdout.trim()) chat.say(stdout.trim());
  }
};
