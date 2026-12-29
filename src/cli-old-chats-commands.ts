/** `amc sessions bring` and `amc sessions brought`: old chats of other programs, for the person at this terminal (docs/CHATS.md). */
import type { Command } from "commander";
import { lstatSync, readdirSync, readFileSync } from "node:fs";
import { extname, join } from "node:path";
import { PROGRAMS, readOldChats, type OldChat } from "./console/assets/oldChats/read.js";
import { bringOldChats, deleteOldChats, MOST_OLD_CHATS, oldChat, oldChats, searchOldChats, type OldChatRow } from "./studio/oldChats.js";
import { escapeTerminalControls, oneLineText } from "./utils/terminalEscape.js";
import { toErrorMessage } from "./utils/errors.js";
import { terminalPerson } from "./you/aboutYouPerson.js";
import { THIS_COMPUTER } from "./you/personalFile.js";

const MOST_FILES = 5_000, MOST_FILE_BYTES = 200 * 1024 * 1024, AT_ONCE = 20;

/** The files of a folder that can hold chats, newest first. A link is never followed. */
export function filesIn(path: string): readonly string[] {
  const found: { readonly path: string; readonly at: number }[] = [];
  const look = (here: string, deep: number): void => {
    const stat = lstatSync(here);
    if (stat.isDirectory() && deep < 8) { for (const name of readdirSync(here)) look(join(here, name), deep + 1); return; }
    if (stat.isFile() && stat.size <= MOST_FILE_BYTES && [".jsonl", ".json"].includes(extname(here))) found.push({ path: here, at: stat.mtimeMs });
  };
  look(path, 0);
  return found.sort((a, b) => b.at - a.at).slice(0, MOST_FILES).map(one => one.path);
}

const line = ({ id, title, program, at, turns, folder }: Pick<OldChatRow, "title" | "program" | "at" | "folder"> & { readonly id: string; readonly turns: number }): string =>
  oneLineText([`${id}${title}`, PROGRAMS[program], at === 0 ? null : new Date(at).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" }), folder || null, turns === 1 ? "1 message" : `${turns} messages`].filter(Boolean).join(" · "), 1024);
const count = (number: number): string => number === 1 ? "1 chat" : `${number} chats`;

async function sure(question: string): Promise<boolean> {
  if (!process.stdin.isTTY || !process.stdout.isTTY) return false;
  const { default: inquirer } = await import("inquirer");
  return (await inquirer.prompt<{ go: boolean }>([{ type: "confirm", name: "go", message: question, default: false }])).go;
}

export function registerOldChatsCommands(sessions: Command): void {
  const answer = async (work: (person: string, options: { readonly workspace: string }) => string | Promise<string>): Promise<void> => {
    const workspace = process.cwd();
    try {
      const person = terminalPerson(workspace);
      if (person === null) throw new Error("AMC could not check who you are in this folder, so nothing changed.");
      console.log(escapeTerminalControls(await work(person, { workspace })));
    } catch (error) { console.error(escapeTerminalControls(toErrorMessage(error))); process.exitCode = 1; }
  };
  sessions.command("bring <path>").description("Bring old chats over from Claude Code, Codex, pi, ChatGPT or Claude").option("--yes", "bring them without a question")
    .action((path: string, { yes = false }: { yes?: boolean }) => answer(async (person, options) => {
      const found = new Map<string, OldChat>();
      for (const file of filesIn(path)) for (const chat of readOldChats(readFileSync(file, "utf8"))) if (!found.has(`${chat.program} ${chat.source}`)) found.set(`${chat.program} ${chat.source}`, chat);
      const chats = [...found.values()].sort((a, b) => b.at - a.at).slice(0, MOST_OLD_CHATS);
      if (chats.length === 0) return "AMC found no chat there. It reads the chat files of Claude Code, Codex and pi, and conversations.json of ChatGPT and Claude.";
      console.log(escapeTerminalControls([...chats.slice(0, 20).map(chat => line({ ...chat, id: "", turns: chat.turns.length })), ...(chats.length > 20 ? [`and ${chats.length - 20} more`] : []), ""].join("\n")));
      if (!yes && !await sure(`Bring ${count(chats.length)} over? The files stay as they are.`)) return process.stdin.isTTY ? "Nothing changed." : `Nothing changed. To do it: amc sessions bring ${JSON.stringify(path)} --yes`;
      for (let at = 0; at < chats.length; at += AT_ONCE) bringOldChats(person, chats.slice(at, at + AT_ONCE), options);
      return `${count(chats.length)} came over. AMC did not record them, so they are no evidence. Read them: amc sessions brought${person === THIS_COMPUTER ? "\nThey stand in this terminal only. An account in the browser has its own page: Old chats." : ""}`;
    }));
  sessions.command("brought [words...]").description("List the old chats that you brought over, find words in them, or read one by its number").option("--delete", "delete the chat with this number for good").option("--delete-all", "delete all of them for good")
    .action((typed: string[], { delete: remove = false, deleteAll = false }: { delete?: boolean; deleteAll?: boolean }) => answer(async (person, options) => {
      const { chats, problem } = oldChats(person), wanted = typed.join(" ").trim(), number = (one: OldChatRow): string => one.id.slice(0, 8);
      if (problem !== null) throw new Error(problem);
      if (chats.length === 0) return "You brought no old chats over yet. Bring some: amc sessions bring <file or folder>";
      const one = chats.find(chat => chat.id === wanted || number(chat) === wanted);
      if (remove || deleteAll) {
        if (deleteAll ? wanted !== "" : one === undefined) throw new Error("Name one chat by its number: amc sessions brought 1a2b3c4d --delete. For all of them: amc sessions brought --delete-all");
        const gone = deleteAll ? chats : [one!];
        if (!await sure(`Delete ${deleteAll ? count(gone.length) : one!.title} for good?`)) return "Nothing changed. AMC deletes only after your yes in this terminal.";
        return `${count(deleteOldChats(person, gone.map(({ id }) => id), options))} deleted. The files of the other program stay as they are.`;
      }
      if (one !== undefined) {
        const { turns } = oldChat(person, one.id);
        return [line({ ...one, id: "" }), "Brought over. AMC did not record this.", ...(one.cut ? ["The beginning was too long and is not here."] : []), ...turns.map(({ who, text }) => `\n${who === "you" ? "You" : PROGRAMS[one.program]}:\n${text}`)].join("\n");
      }
      const hits = wanted === "" ? null : new Set(searchOldChats(person, wanted).map(({ id }) => id)), rows = hits === null ? chats : chats.filter(({ id }) => hits.has(id));
      return rows.length === 0 ? `No old chat has the words ${wanted}.` : [...rows.map(chat => line({ ...chat, id: `${number(chat)}  ` })), "", "Read one: amc sessions brought <number>"].join("\n");
    }));
}
