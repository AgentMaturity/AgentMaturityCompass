import { companyName } from "../../you/aboutYouCompanies.js";
import { lastThoughts, NO_ANSWER, openSteps, thoughtLines } from "../nativeChatSteps.js";
import type { ChatCommand } from "./command.js";

export const show: ChatCommand = {
  name: "show",
  group: "see",
  words: "[number]",
  pro: true,
  whileWorking: true,
  description: "Open a step of the last answer",
  async run(words, { workspace, provider, log, say, own }) {
    const record = own.record();
    if (words === "thinking") {
      if (record === null) { say(NO_ANSWER); return; }
      const text = lastThoughts(workspace, record);
      if (text === "") say(companyName(provider) === "OpenAI" ? "The last answer has no thinking that AMC could keep. OpenAI writes a few lines about it when you begin the chat with: amc chat --set chat.summary=always"
        : "The last answer has no thinking that AMC could keep. Many AIs do not write it down."); else for (const line of thoughtLines(text, process.stdout.columns ?? null)) log(line);
      return;
    }
    const which = words === "" ? "last" : words === "all" ? "all" : /^[1-9][0-9]{0,4}$/.test(words) ? Number(words) : null;
    if (which === null) { say("Type /show 3 for step 3, /show for the last step, /show all, or /show thinking for what the AI thought."); return; }
    if (record === null) { say(NO_ANSWER); return; }
    for (const line of openSteps(workspace, record, which)) log(line);
  }
};
