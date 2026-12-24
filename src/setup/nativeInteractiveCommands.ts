import { fuzzyMatch } from "../repl/replParser.js";
import { CHAT_COMMANDS } from "./chat-commands/index.js";

/** Shared command names for help, terminal completion and extension reservation. */
export const NATIVE_INTERACTIVE_COMMANDS: readonly { readonly name: string; readonly description: string }[] = CHAT_COMMANDS;

/** Complete command names only; task text and command arguments remain untouched. */
export function nativeInteractiveCompleter(line: string, dynamicNames: readonly string[] = []): [string[], string] {
  if (!/^\/[a-z0-9_-]*$/.test(line)) return [[], line];
  const commands = [...new Set([
    ...NATIVE_INTERACTIVE_COMMANDS.map(command => `/${command.name}`),
    ...dynamicNames.map(name => name.startsWith("/") ? name : `/${name}`)
  ].filter(name => /^\/[a-z][a-z0-9_-]*$/.test(name)))];
  const exact = commands.filter(command => command.startsWith(line));
  return [exact.length > 0 ? exact : commands.filter(command => fuzzyMatch(line, command)).slice(0, 8), line];
}
