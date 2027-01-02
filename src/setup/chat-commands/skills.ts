import { SKILLS_COUNT } from "../../extensions/whenItCounts.js";
import { listSkills, type SkillCard } from "../../skills/skillDesk.js";
import { escapeTerminalControls } from "../../tools/builtin/askUserTool.js";
import type { ChatCommand } from "./command.js";

const AT_ONCE = 30;
const short = (text: string): string => text.length > 100 ? text.slice(0, 99) + "…" : text;
const waits = ({ state }: SkillCard): boolean => state === "waiting" || state === "changed";
/** How many skills wait for the person, and where they are. Null when none does. */
export function waitingWords(all: readonly SkillCard[]): string | null {
  const count = all.filter(waits).length;
  return count === 0 ? null : `${count} ${count === 1 ? "waits" : "wait"} for you. /skills waiting shows ${count === 1 ? "it" : "them"}.`;
}

export const skills: ChatCommand = {
  name: "skills",
  group: "tools",
  words: "[word]",
  description: "Show your skills and start one",
  async run(words, chat) {
    const { skills: all, notes } = listSkills(chat.workspace);
    for (const note of notes) chat.say(escapeTerminalControls(note));
    if (words === "waiting") {
      const waiting = all.filter(waits);
      if (waiting.length === 0) return chat.say("No skill waits for you.");
      for (const one of waiting.slice(0, AT_ONCE)) {
        chat.say(escapeTerminalControls(`${one.name}: ${one.why}`));
        chat.log(`  amc skills review ${escapeTerminalControls(one.name)}`);
      }
      if (waiting.length > AT_ONCE) chat.say(`${waiting.length - AT_ONCE} more on the page Skills.`);
      return chat.say(`Decide on the page Skills, or with amc skills review in another terminal. ${SKILLS_COUNT}`);
    }
    const word = words.toLowerCase(), ready = all.filter(one => one.start !== null), found = ready.filter(one => `${one.name} ${one.about}`.toLowerCase().includes(word));
    const shown = found.slice(0, AT_ONCE), waiting = waitingWords(all);
    shown.forEach((one, at) => { chat.say(escapeTerminalControls(`${at + 1}. ${one.start}  ${short(one.about)}`)); });
    if (found.length > shown.length) chat.say(`${found.length - shown.length} more. Type /skills and a word to find one.`);
    if (waiting !== null) chat.say(waiting);
    if (found.length === 0) return chat.say(ready.length === 0 ? "No skill works here yet. Write one on the page Skills." : "No skill fits this word.");
    const answer = (await chat.question("Number of the skill, then your words (blank cancels): "))?.trim();
    if (!answer) return;
    const [, number, rest = ""] = /^(\d+)(?:\s+([\s\S]*))?$/.exec(answer) ?? [], chosen = shown[Number(number) - 1];
    if (chosen === undefined) throw new Error("Choose a number from the list.");
    return `${chosen.start} ${rest}`.trim();
  }
};
