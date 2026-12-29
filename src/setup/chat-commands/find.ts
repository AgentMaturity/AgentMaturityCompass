import { findClosest } from "../../repl/replParser.js";
import { escapeTerminalControls } from "../../utils/terminalEscape.js";
import { ownSentence } from "../../utils/terminalMarkdown.js";
import { isVaultLockedError } from "../../vault/vaultLockedError.js";
import type { ChatCommand } from "./command.js";

const COMMAND = /^\/([a-zA-Z0-9][a-zA-Z0-9_-]{0,63}(?::[a-zA-Z0-9][a-zA-Z0-9_-]{0,63})?)(?:\s+([\s\S]*))?$/;

export type TypedLine =
  | { readonly kind: "message" }
  /** `command` is undefined for the name of a skill or an add-on, or for a name that nobody has. */
  | { readonly kind: "command"; readonly name: string; readonly words: string; readonly command: ChatCommand | undefined }
  | { readonly kind: "refused"; readonly why: string };

/** What a line of the person is: words for the AI, or a command. A path such as /Users/me/notes.txt is words. */
export function readLine(line: string, commands: readonly ChatCommand[]): TypedLine {
  const text = line.trim();
  if (text === "?" || text === "/") return readLine("/help", commands);
  // As in other programs. The command says how these words go to the AI.
  if (/^(?:exit|quit)$/i.test(text)) return { kind: "command", name: "exit", words: text, command: commands.find(one => one.name === "exit") };
  if (!text.startsWith("/") || /^\/\S*\//.test(text)) return { kind: "message" };
  const typed = COMMAND.exec(text);
  if (typed === null) return { kind: "refused", why: unknownCommand(/^\/(\S*)/.exec(text)![1]!, commands.map(one => one.name)) };
  if (!line.startsWith("/")) return { kind: "refused", why: "Write the / of a command as the first character. /help shows the commands." };
  const name = typed[1]!;
  return { kind: "command", name, words: (typed[2] ?? "").trim(), command: commands.find(one => one.name === name || one.also?.includes(name)) };
}

/** What other programs do behind a sign, and AMC does outside the chat. */
const OUTSIDE: Readonly<Record<string, string>> = {
  settings: "settings list", config: "settings list", theme: "settings list colour", voice: "settings list voice", "privacy-settings": "leaves", login: "login", logout: "login",
  agents: "fleet status", menu: "menu", update: "update", upgrade: "update", ide: "editor", import: "sessions bring <folder>"
};

/** Says that nobody has this name, and which name is near. */
export function unknownCommand(name: string, names: readonly string[]): string {
  if (Object.hasOwn(OUTSIDE, name)) return `This is no command of the chat. AMC does it in another window: amc ${OUTSIDE[name]!}`;
  if (name === "schedule" || name === "loop") return "AMC asks an AI at set times on its page Schedules. Type /browser to open AMC in your browser.";
  const letters = (word: string) => [...word.toLowerCase()].sort().join(""); // two swapped letters are the usual slip
  const near = names.find(one => letters(one) === letters(name)) ?? findClosest(name, [...names], name.length < 4 ? 1 : 2)[0];
  return `AMC has no command /${escapeTerminalControls(name.slice(0, 64))}. ${near === undefined ? "/help all shows every command." : `Did you mean /${near}?`}`;
}

/** The words of a command that said no. */
export function refusedWords(error: unknown): string {
  if (isVaultLockedError(error)) return "The keys of this folder are locked, so AMC cannot sign here. Type /exit, open the chat again and give the passphrase.";
  const refused = escapeTerminalControls(error instanceof Error ? error.message : "Native command refused.");
  return refused.includes(": amc ") ? refused : ownSentence(refused); // a command stays in one piece, so that it can be copied
}
