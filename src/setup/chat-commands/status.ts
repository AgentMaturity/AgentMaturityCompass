import type { ChatCommand } from "./command.js";

export const status: ChatCommand = {
  name: "status",
  group: "see",
  words: "[all]",
  whileWorking: true,
  description: "Show the AI, its limits and the cost",
  async run(words, { say, log, own }) {
    const all = words.trim().toLowerCase() === "all";
    if (words !== "" && !all) { say("Type /status, or /status all for every detail."); return; }
    // Commands stay on one line so they can be copied; the prose wraps.
    for (const line of own.status(all)) if ("copy" in line) log(line.copy); else say(line.say);
  }
};
