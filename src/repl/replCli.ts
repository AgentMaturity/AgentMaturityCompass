/**
 * Register the REPL as a Commander command. Bare `amc` opens the front door.
 */

import type { Command } from "commander";

export function registerReplCommand(program: Command): void {
  program
    .command("shell")
    .description("Interactive AMC session — natural language + commands")
    .option("--agent <id>", "Agent to use", "default")
    .option("--no-color", "Disable colored output")
    .action(async (opts: { agent?: string; color?: boolean }) => {
      if (opts.color === false) {
        process.env["NO_COLOR"] = "1";
      }
      const { startRepl } = await import("./amcRepl.js");
      await startRepl({ agent: opts.agent });
    });
}
