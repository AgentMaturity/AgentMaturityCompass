import { settingAt } from "../../settings/register.js";
import { terminalPerson } from "../../you/aboutYouPerson.js";
import { NO_OWN_WAY, OWN_WAY, ownWay, ownWayStaysOut } from "../../you/ownWay.js";
import type { ChatCommand } from "./command.js";

const control = settingAt("chat.style").control;
const WAYS: Readonly<Record<string, string>> = control.kind === "choice" ? control.values : {};

export const style: ChatCommand = {
  name: "style",
  description: "Choose how the AI answers.",
  changes: true,
  run: async (words, chat) => {
    if (chat.style === null) { chat.say("This agent keeps its own instruction, so you cannot choose how it answers."); return; }
    const wanted = words.toLowerCase(), names = Object.keys(WAYS).join(", ");
    if (wanted === "") { chat.say(`How it answers: ${WAYS[chat.style]}. Choose another way with /style and one of these: ${names}.`); return; }
    if (!Object.hasOwn(WAYS, wanted)) throw new Error(`AMC does not know this way of answering. Choose one of these: ${names}.`);
    const person = wanted === OWN_WAY ? terminalPerson(chat.workspace) : null, way = ownWay(person, { workspace: chat.workspace });
    if (wanted === OWN_WAY && way === null) throw new Error(NO_OWN_WAY);
    chat.change({ style: wanted });
    chat.say(`How it answers: ${WAYS[wanted]}${way === null ? "" : `, ${way.name}`}, from your next message on. This counts for this chat.`);
    const out = way === null ? null : chat.aboutMe ? ownWayStaysOut(person, { workspace: chat.workspace, ai: chat.provider }) : "The AI gets nothing that AMC knows about you in this chat, so the answer comes in the normal way.";
    if (out !== null) chat.say(out);
    chat.log(`For all new chats: amc settings set chat.style ${wanted}`);
  }
};
