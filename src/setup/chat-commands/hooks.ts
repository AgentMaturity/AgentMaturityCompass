import { readHooks } from "../../extensions/hookDesk.js";
import { HOOKS_COUNT } from "../../extensions/whenItCounts.js";
import { escapeTerminalControls } from "../../tools/builtin/askUserTool.js";
import type { ChatCommand } from "./command.js";

export const hooks: ChatCommand = {
  name: "hooks",
  pro: true,
  group: "tools",
  whileWorking: true,
  description: "Show the hooks of this folder",
  run: async (_, chat) => {
    const { why, hooks: own, allOff, state, organisation } = readHooks(chat.workspace);
    const say = (line: string): void => { chat.say(escapeTerminalControls(line)); };
    say(why);
    for (const one of own) say(`- ${one.sentence}${one.misses === null ? "" : ` ${one.misses.words}`}${one.off && !allOff ? " It is switched off." : ""}`);
    if (organisation !== null) {
      say(`Required by your organisation. ${organisation.why}`);
      for (const one of organisation.hooks) say(`- ${one.sentence}${one.misses === null ? "" : ` ${one.misses.words}`}`);
    }
    if (state !== "none") say(HOOKS_COUNT);
    say("Read, trust and try them on the page Hooks, or with amc native-extension hooks in another terminal.");
  }
};
