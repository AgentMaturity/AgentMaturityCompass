import chalk from "chalk";
import { escapeTerminalControls } from "../../utils/terminalEscape.js";
import type { ChatCommand } from "./command.js";

const GROUPS = { chat: "Your chats", ai: "The AI", files: "Your files", see: "Look and check", tools: "Tools and add-ons" } as const;
const KEYS = ["Enter sends. Ctrl+J starts a new line.", "Up brings back earlier questions, Ctrl+R searches them.", "Tab completes a command, and a file name after @.", "Ctrl+G opens your editor. Drop a picture to add it.",
  "While the AI works: Enter tells the AI now, Tab waits,",
  "Up takes a waiting message back, Esc stops the work.",
  "@name adds a file or a picture of this folder.",
  "!npm test runs a command of yours inside the fence.", "Ctrl+C empties the box, stops the work or leaves the chat."];

/** The lines of /help. Each fits a window of 60 letters. */
export function helpLines(commands: readonly ChatCommand[], all: boolean): string[] {
  const shown = commands.filter(one => all || one.pro !== true);
  const groups = Object.entries(GROUPS).flatMap(([group, title]) => {
    const rows = shown.filter(one => (one.group ?? "tools") === group);
    return rows.length === 0 ? [] : [title, ...rows.map(one => `  ${`/${one.name}${one.words === undefined ? "" : ` ${one.words}`}`.padEnd(16)} ${one.description}`), ""];
  });
  const others = shown.flatMap(one => (one.also ?? []).map(name => `/${name} is /${one.name}`));
  return [...groups, "Keys", ...KEYS.map(line => `  ${line}`), "",
    ...(all ? [`Other names: ${others.join(", ")}.`] : ["/help all shows every command."])];
}

export const help: ChatCommand = {
  name: "help",
  group: "see",
  words: "[all]",
  whileWorking: true,
  description: "Show the commands and the keys",
  async run(words, { say, log, own }) {
    for (const line of helpLines(own.commands, words === "all")) if (line.startsWith("  ")) log(line); else say(/^[A-Z][a-z -]+$/.test(line) ? chalk.bold(line) : line);
    const addOns = own.extensions.prepareTurn().commands.map(one => `/${one.name}`), skills = own.skills().map(name => `/${escapeTerminalControls(name)}`);
    if (addOns.length) say(`Commands of your add-ons: ${addOns.join(", ")}`);
    if (skills.length) say(`Your skills: ${skills.join(", ")}`);
  }
};
