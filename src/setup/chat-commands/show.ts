import { openSteps } from "../nativeChatSteps.js";
import type { ChatCommand } from "./command.js";

export const show: ChatCommand = {
  name: "show",
  group: "see",
  words: "[number]",
  pro: true,
  whileWorking: true,
  description: "Open a step of the last answer",
  async run(words, { workspace, log, say, own }) {
    const record = own.record(), which = words === "" ? "last" : words === "all" ? "all" : /^[1-9][0-9]{0,4}$/.test(words) ? Number(words) : null;
    if (which === null) { say("Type /show 3 for step 3, /show for the last step, or /show all."); return; }
    if (record === null) { say("There is no answer yet. Ask something first."); return; }
    for (const line of openSteps(workspace, record, which)) log(line);
  }
};
