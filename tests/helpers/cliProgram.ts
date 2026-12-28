import type { Command } from "commander";
import { vi } from "vitest";

/** Take AMC's registered commands before the entry point parses the test runner's arguments. */
export async function cliProgram(): Promise<Command> {
  const { Command } = await import("commander");
  const fatal = await import("../../src/runtime/fatalDiagnostic.js");
  const handlers = vi.spyOn(fatal, "installFatalHandlers").mockImplementation(() => undefined);
  let program: Command | undefined;
  const parse = vi.spyOn(Command.prototype, "parseAsync").mockImplementationOnce(function (this: Command) {
    program = this;
    return Promise.resolve(this);
  });
  try {
    await import("../../src/cli.js");
    if (!program) throw new Error("AMC did not register the CLI.");
    return program;
  } finally { parse.mockRestore(); handlers.mockRestore(); }
}
