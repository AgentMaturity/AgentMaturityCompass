import { settingAt } from "../../settings/register.js";
import { terminalPerson } from "../../you/aboutYouPerson.js";
import { NO_OWN_WAY, OWN_WAY, ownWay, ownWayStaysOut } from "../../you/ownWay.js";
import type { ChatCommand } from "./command.js";

const control = settingAt("chat.style").control;
const WAYS: Readonly<Record<string, string>> = control.kind === "choice" ? control.values : {};

export const style: ChatCommand = {
  name: "style",
  also: ["output-style", "personality"],
  group: "ai",
  words: "[way]",
  description: "Choose how the AI answers",
  changes: true,
  run: async (words, chat) => {
    if (chat.style === null) { chat.say("This agent keeps its own instruction, so you cannot choose how it answers."); return; }
    const person = terminalPerson(chat.workspace), mine = ownWay(person, { workspace: chat.workspace });
    const offered = Object.entries(WAYS).filter(([value]) => value !== OWN_WAY || mine !== null).map(([value, title]) => ({ value, name: `${title}${value === OWN_WAY ? `: ${mine!.name}` : ""}${value === chat.style ? " (now)" : ""} · /style ${value}` }));
    const wanted = words === "" ? await chat.pick("How should the AI answer?", offered) : words.toLowerCase();
    if (wanted === null || wanted === chat.style) { chat.say("Nothing was changed."); return; }
    if (!Object.hasOwn(WAYS, wanted)) throw new Error(`AMC does not know this way of answering. Choose one of these: ${offered.map(one => one.value).join(", ")}.`);
    const way = wanted === OWN_WAY ? mine : null;
    if (wanted === OWN_WAY && way === null) throw new Error(NO_OWN_WAY);
    chat.change({ style: wanted });
    chat.say(`How it answers: ${WAYS[wanted]}${way === null ? "" : `, ${way.name}`}, from your next message on. This counts for this chat.`);
    const out = way === null ? null : chat.aboutMe ? ownWayStaysOut(person, { workspace: chat.workspace, ai: chat.provider }) : "The AI gets nothing that AMC knows about you in this chat, so the answer comes in the normal way.";
    if (out !== null) chat.say(out);
    chat.log(`For all new chats: amc settings set chat.style ${wanted}`);
  }
};
