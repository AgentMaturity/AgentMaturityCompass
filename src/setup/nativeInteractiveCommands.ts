import { fuzzyMatch } from "../repl/replParser.js";
import { CHAT_COMMANDS } from "./chat-commands/index.js";
import { completeFileName } from "./nativeChatFiles.js";

/** Every name that a command of the chat answers to, so no skill or add-on can take one. */
export const NATIVE_INTERACTIVE_NAMES: readonly string[] = CHAT_COMMANDS.flatMap(command => [command.name, ...(command.also ?? [])]);

/** Completes the name of a command, or the file name behind an @ when there is a folder to look in. Other words stay as they are. */
export function nativeInteractiveCompleter(line: string, dynamicNames: readonly string[] = [], workspace?: string): [string[], string] {
  if (!/^\/[a-z0-9_-]*$/.test(line)) return workspace === undefined ? [[], line] : completeFileName(workspace, line);
  const commands = [...new Set([
    ...CHAT_COMMANDS.map(command => `/${command.name}`),
    ...dynamicNames.map(name => name.startsWith("/") ? name : `/${name}`)
  ].filter(name => /^\/[a-z][a-z0-9_-]*$/.test(name)))];
  const exact = commands.filter(command => command.startsWith(line)), other = NATIVE_INTERACTIVE_NAMES.map(name => `/${name}`).filter(name => name.startsWith(line));
  return [exact.length > 0 ? exact : other.length > 0 ? other : commands.filter(command => fuzzyMatch(line, command)).slice(0, 8), line];
}
