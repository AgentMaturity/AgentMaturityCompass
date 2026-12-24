import { effortLevels } from "../../llm/effortLevels.js";
import { settingAt } from "../../settings/register.js";
import { inWords } from "../../settings/settingTypes.js";
import type { ChatCommand } from "./command.js";
import { turned } from "./own.js";

export const effort: ChatCommand = {
  name: "effort",
  group: "ai",
  pro: true,
  words: "[level]",
  description: "Say how hard the AI thinks",
  async run(words, { provider, model, tools, say, error, pick, own }) {
    const { offered } = effortLevels(provider, model, tools), level = words.toLowerCase();
    if (offered.length === 0) { error("This AI has no levels of thinking that AMC can set. It decides by itself."); return; }
    if (offered.length === 1) { error("DeepSeek can think only in a chat that uses a folder."); return; }
    const named = (value: string) => `${value} · ${inWords(settingAt("chat.effort").control, value)}`;
    const taken = words === "" ? await pick("How hard should the AI think?", offered.map(value => ({ name: named(value), value }))) : offered.find(value => value === level);
    if (taken === null) { say("Nothing was changed."); return; }
    if (taken === undefined) { error(`This AI has these levels: ${offered.join(", ")}.`); return; }
    if (!await turned(own, { effort: taken }, error)) return;
    say(`${named(taken)}: this counts from your next question on.`);
  }
};
