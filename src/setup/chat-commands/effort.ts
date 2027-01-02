import { chatChoices } from "../../settings/chatSettings.js";
import { settingAt } from "../../settings/register.js";
import { settingsFrom } from "../../settings/settingsStore.js";
import { inWords, type SettingValue } from "../../settings/settingTypes.js";
import type { ChatCommand } from "./command.js";
import { mayLeaveSteps, turned } from "./own.js";

export const effort: ChatCommand = {
  name: "effort",
  group: "ai",
  pro: true,
  words: "[level]",
  description: "Say how hard the AI thinks",
  async run(words, view) {
    const { workspace, agentId, provider, model, tools, say, error, pick, own } = view;
    // With the highest level that an owner allows here.
    const { offered: levels = [], note } = chatChoices({ provider, model, tools, workspace, agentId }, settingsFrom({})).find(one => one.id === "chat.effort")!, level = words.toLowerCase(), offered = ["auto", ...levels];
    if (levels.length === 0) { error(note ?? "This AI has no levels of thinking that AMC can set. It decides by itself."); return; }
    const named = (value: SettingValue) => `${value} · ${inWords(settingAt("chat.effort").control, value)}`;
    const taken = words === "" ? await pick("How hard should the AI think?", offered.map(value => ({ name: named(value), value }))) : offered.find(value => value === level);
    if (taken === null) { say("Nothing was changed."); return; }
    if (taken === undefined) { error(`This AI has these levels: ${offered.join(", ")}.`); return; }
    if (!await turned(own, { effort: String(taken) }, error, mayLeaveSteps(view))) return;
    say(`${named(taken)}: this counts from your next question on.`);
  }
};
