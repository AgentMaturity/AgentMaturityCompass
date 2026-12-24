import { fuzzyMatch } from "../repl/replParser.js";
import { CHAT_COMMANDS } from "./chat-commands/index.js";

/** Every name that a command of the chat answers to, so no skill or add-on can take one. */
export const NATIVE_INTERACTIVE_NAMES: readonly string[] = CHAT_COMMANDS.flatMap(command => [command.name, ...(command.also ?? [])]);

/** Complete command names only; task text and command arguments remain untouched. */
export function nativeInteractiveCompleter(line: string, dynamicNames: readonly string[] = []): [string[], string] {
  if (!/^\/[a-z0-9_-]*$/.test(line)) return [[], line];
  const commands = [...new Set([
    ...CHAT_COMMANDS.map(command => `/${command.name}`),
    ...dynamicNames.map(name => name.startsWith("/") ? name : `/${name}`)
  ].filter(name => /^\/[a-z][a-z0-9_-]*$/.test(name)))];
  const exact = commands.filter(command => command.startsWith(line)), other = NATIVE_INTERACTIVE_NAMES.map(name => `/${name}`).filter(name => name.startsWith(line));
  return [exact.length > 0 ? exact : other.length > 0 ? other : commands.filter(command => fuzzyMatch(line, command)).slice(0, 8), line];
}
