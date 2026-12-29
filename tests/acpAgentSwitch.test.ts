/** An editor that starts `amc --agent <name> acp` gets that agent, as every other command of AMC does. */
import { Command } from "commander";
import { afterEach, expect, test, vi } from "vitest";
import { registerAcpCommands } from "../src/acp/acpCli.js";
import * as stdio from "../src/acp/acpStdioMain.js";

afterEach(() => { vi.restoreAllMocks(); });

test.each([
  [["--agent", "writer", "acp"], "writer"],
  [["--agent", "writer", "acp", "--agent-id", "reader"], "reader"],
  [["acp", "--agent-id", "reader"], "reader"],
  [["acp"], "default"]
])("%j runs as %s", async (words, agentId) => {
  const start = vi.spyOn(stdio, "startAcpStdio").mockReturnValue({ close: async () => {} } as unknown as ReturnType<typeof stdio.startAcpStdio>);
  const program = new Command("amc").enablePositionalOptions().exitOverride().option("--agent <agentId>", "agent ID");
  registerAcpCommands(program);
  await program.parseAsync(["node", "amc", ...words]);
  expect(start).toHaveBeenCalledWith(expect.objectContaining({ agentId }));
});
