import { readHooksHere, type HooksList } from "../../extensions/hookDesk.js";
import { HOOKS_COUNT } from "../../extensions/whenItCounts.js";
import { escapeTerminalControls } from "../../tools/builtin/askUserTool.js";
import type { ChatCommand } from "./command.js";

/** One hook in one line, with what stands in its way. */
const line = ({ sentence, misses, stopped, mayRefuse, off }: HooksList["hooks"][number], allOff = false): string => `- ${[sentence, misses?.words,
  stopped !== null && `AMC does not start it here${mayRefuse ? ", so it refuses everything that the hook checks" : ""}. ${stopped}`, off && !allOff && "It is switched off."].filter(Boolean).join(" ")}`;

/** The person's own hooks for all folders, for `/hooks` and `amc native-extension hooks inspect`. Nothing when there are none. */
export function yourHooks({ mine }: ReturnType<typeof readHooksHere>): readonly string[] {
  if (mine.state === "none") return [];
  const here = mine.leftOut !== null || mine.state === "off" ? "" : mine.here ? " They are on here." : " They do not run here.";
  return [`Yours, in all folders.${here} ${mine.leftOut ?? mine.why}`, ...mine.hooks.map(one => line(one, mine.allOff)), "Read, trust and switch these on the page Hooks."];
}

export const hooks: ChatCommand = {
  name: "hooks",
  pro: true,
  group: "tools",
  whileWorking: true,
  description: "Show the hooks of this folder and your own ones",
  run: async (_, chat) => {
    const all = readHooksHere(chat.workspace), { why, hooks: own, allOff, state, organisation, mine } = all;
    const say = (text: string): void => { chat.say(escapeTerminalControls(text)); };
    say(why);
    for (const one of own) say(line(one, allOff));
    for (const text of yourHooks(all)) say(text);
    if (organisation !== null) {
      say(`Required by your organisation. ${organisation.why}`);
      for (const one of organisation.hooks) say(line(one));
    }
    if (state !== "none" || mine.state !== "none") say(HOOKS_COUNT);
    if (state !== "none" || mine.state === "none") say("Read, trust and try the hooks of this folder on the page Hooks, or with amc native-extension hooks in another terminal.");
  }
};
