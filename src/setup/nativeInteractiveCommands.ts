import { fuzzyMatch } from "../repl/replParser.js";
import { CHAT_COMMANDS } from "./chat-commands/index.js";

/** Shared command names for help, terminal completion and extension reservation. */
export const NATIVE_INTERACTIVE_COMMANDS: readonly { readonly name: string; readonly description: string }[] = [
  { name: "help", description: "Show session scope and available commands." },
  { name: "status", description: "Show the session, settings, workspace limits, usage and how to resume." },
  { name: "model", description: "Show the model; /model <name> uses another model from the next task." },
  { name: "plan", description: "Turn plan mode on or off from the next task: the agent can only read and hands you a plan. With words after it, AMC sends them at once." },
  { name: "steer", description: "Type /steer followed by a message while your task is running." },
  { name: "clear", description: "Clear the screen and start a new conversation; the current session is kept." },
  { name: "inspect", description: "Inspect the current recorded session." },
  { name: "verify", description: "Check the current session's evidence." },
  { name: "compact", description: "Review and summarize a recorded event range." },
  { name: "fork", description: "Queue a child session; /fork cancel clears the queue." },
  { name: "sessions", description: "Browse recorded sessions without acquiring a writer." },
  { name: "resume", description: "Inspect and select a recorded session to resume." },
  { name: "mcp", description: "Show the last mounted MCP receipt and tool grants." },
  { name: "extensions", description: "List loaded signed extensions and their commands." },
  { name: "load", description: "Load an already signed extension manifest." },
  { name: "unload", description: "Unload an extension for future turns." },
  ...CHAT_COMMANDS,
  { name: "exit", description: "Leave chat and print continuation commands." }
];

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
