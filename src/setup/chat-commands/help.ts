import chalk from "chalk";
import { wrapLine } from "../../utils/terminalMarkdown.js";
import { escapeTerminalControls } from "../../utils/terminalEscape.js";
import { FIRST_KEYS, inWords, keysFor, readChatKeys, type ChatKeys } from "../nativeChatKeys.js";
import { listSkills } from "../../skills/skillDesk.js";
import type { ChatCommand } from "./command.js";
import { waitingWords } from "./skills.js";

const GROUPS = { chat: "Your chats", ai: "The AI", files: "Your files", see: "Look and check", amc: "AMC", tools: "Tools and add-ons" } as const;
const keyLines = (now: ChatKeys): readonly string[] => [`Enter sends. ${inWords(keysFor("line", now))} starts a new line.`, `Up brings back earlier questions, ${inWords(keysFor("search", now))} searches them.`, "Tab completes a command, and a file name after @.", `${inWords(keysFor("editor", now))} opens your editor.`, `Drop a picture or press ${inWords(keysFor("picture", now))} to paste one.`,
  "While the AI works: Enter tells the AI now, Tab waits,",
  "Up takes a waiting message back, Esc stops the work.",
  "@name adds a file or a picture of this folder.",
  "!npm test runs your command. It changes only this folder.", "Shift+Tab: ask as usual, plan first, ask less or more.", `${inWords(keysFor("thinking", now))} shows or hides what the AI thinks.`, `${inWords(keysFor("steps", now))} shows the steps of the last answer.`, "Ctrl+C empties the box or stops the work. Twice leaves."];

/** The lines of /help. Each fits a window of 60 letters. */
export function helpLines(commands: readonly ChatCommand[], all: boolean, now: ChatKeys = FIRST_KEYS): string[] {
  const shown = commands.filter(one => all || one.pro !== true);
  const groups = Object.entries(GROUPS).flatMap(([group, title]) => {
    const rows = shown.filter(one => (one.group ?? "tools") === group);
    return rows.length === 0 ? [] : [title, ...rows.map(one => `  ${`/${one.name}${one.words === undefined ? "" : ` ${one.words}`}`.padEnd(16)} ${one.description}`), ""];
  });
  const others = shown.flatMap(one => (one.also ?? []).map(name => `/${name} is /${one.name}`));
  return [...groups, "Keys", ...keyLines(now).map(line => `  ${line}`), "",
    ...(all ? wrapLine(`Other names: ${others.join(", ")}.`, 60) : ["/help all shows every command."])];
}

export const help: ChatCommand = {
  name: "help",
  group: "see",
  words: "[all]",
  whileWorking: true,
  description: "Show the commands and the keys",
  async run(words, { workspace, say, log, own }) {
    for (const line of helpLines(own.commands, words === "all", readChatKeys(workspace))) if (line.startsWith("  ")) log(line); else say(/^[A-Z][A-Za-z -]+$/.test(line) ? chalk.bold(line) : line);
    const addOns = own.extensions.prepareTurn().commands.map(one => `/${one.name}`), all = listSkills(workspace).skills;
    const skills = all.flatMap(({ start }) => start === null ? [] : [escapeTerminalControls(start)]), waiting = waitingWords(all);
    if (addOns.length) say(`Commands of your add-ons: ${addOns.join(", ")}`);
    if (skills.length) say(`Your skills: ${skills.join(", ")}`);
    if (waiting !== null) say(`Skills: ${waiting}`);
  }
};
