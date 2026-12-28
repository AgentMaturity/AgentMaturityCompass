import { HOW, readEvery } from "../../console/assets/chat/everyWords.js";
import type { ChatCommand } from "./command.js";

export const every: ChatCommand = {
  name: "every",
  also: ["loop"],
  group: "chat",
  words: "<10m> <question>",
  description: "Ask the same again and again",
  changes: true,
  async run(typed, { say, error, own }) {
    const read = readEvery(typed);
    if ("no" in read) { error(read.no); return; }
    if ("show" in read) { say(own.every.line() ?? HOW); return; }
    if ("off" in read) { say(own.every.stop() ? "AMC does not ask again." : "No question comes again here."); return; }
    own.every.start(read);
    return read.words;
  }
};
