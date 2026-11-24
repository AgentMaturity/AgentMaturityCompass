import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { Command } from "commander";
import { vi } from "vitest";
import { registerAgentCommands } from "../../src/cli-agent-commands.js";
import type { NativeMcpServer } from "../../src/mcp/nativeMcpClient.js";
import { AGENT_ENV_MARKERS } from "../../src/vault/operatorContext.js";
import { trustFolderForTest } from "./trustFolder.js";

export function withNativeMcpPromptCli<T extends { workspace: string; server: NativeMcpServer }>(fixture: T, humanText: string) {
  trustFolderForTest(fixture.workspace);
  for (const marker of AGENT_ENV_MARKERS) vi.stubEnv(marker, undefined);
  const config = join(fixture.workspace, "fixture-prompts.json");
  writeFileSync(config, JSON.stringify({ schemaVersion: 1, server: fixture.server }));
  async function cli(args: string[], isTTY = true) {
    const logs: string[] = [], errors: string[] = [];
    const fail = vi.fn();
    const program = new Command().exitOverride().configureOutput({ writeErr: () => undefined });
    registerAgentCommands(program, { log: line => logs.push(line), error: line => errors.push(line), fail });
    const cwd = process.cwd(); process.chdir(fixture.workspace);
    const tty = Object.getOwnPropertyDescriptor(process.stdin, "isTTY");
    Object.defineProperty(process.stdin, "isTTY", { value: isTTY, configurable: true });
    try { await program.parseAsync(["agent-loop", ...args], { from: "user" }); }
    finally {
      if (tty) Object.defineProperty(process.stdin, "isTTY", tty);
      else Reflect.deleteProperty(process.stdin, "isTTY");
      process.chdir(cwd);
    }
    return { logs, errors, fail };
  }
  return { ...fixture, cli, config, list: () => cli(["mcp-catalog", "--config", config, "--prompts", "--json"]),
    prompt: (args = ["name=Taylor"], text = humanText) => cli(["run", ...(text ? [text] : []),
      "--tools", "none", "--mcp-prompt", "mcp:fixture/greeting", "--mcp-prompt-config", config,
      ...args.flatMap(arg => ["--mcp-prompt-arg", arg]), "--json"]) };
}
