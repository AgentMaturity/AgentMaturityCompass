import { escapeTerminalControls } from "../../tools/builtin/askUserTool.js";
import type { ChatCommand } from "./command.js";

export const help: ChatCommand = {
  name: "help",
  description: "Show session scope and available commands.",
  async run(_, { say, log, own }) {
    own.scope().forEach(say);
    for (const command of own.commands) log(`/${command.name} — ${command.description}`);
    const available = own.extensions.prepareTurn().commands;
    if (available.length) log("Signed extension commands: " + available.map(command => `/${command.name}`).join(", "));
    const skills = own.skills();
    if (skills.length) log("Installed skill names (resolved on use): " + skills.map(name => `/${escapeTerminalControls(name)}`).join(", "));
  }
};
