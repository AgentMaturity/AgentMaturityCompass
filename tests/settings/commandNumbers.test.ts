/** The two numbers of a person for commands: how they reach the program of a chat, and what a command and its output then get. */
import { Command } from "commander";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, vi } from "vitest";

const checks = vi.hoisted(() => ({ running: new Set<string>() }));
vi.mock("../../src/agent/nativeValidation.js", async original => ({ ...await original<object>(), harnessCheckLabel: (callId: string) => checks.running.has(callId) ? { harnessCheck: "Tests" } : {} }));

import { COMMAND_MINUTES, COMMAND_OUTPUT_KB, commandLimitsOf, type CommandLimits } from "../../src/agent/commandLimits.js";
import type { SandboxOutcome } from "../../src/sandbox/sandboxTypes.js";
import { programOptions } from "../../src/settings/chatSettings.js";
import { bashTool } from "../../src/tools/builtin/bashTool.js";
import type { ToolBodyResult, ToolExecution } from "../../src/tools/toolTypes.js";
import { initWorkspace } from "../../src/workspace.js";
import { at, ownHome } from "./home.js";

ownHome();
const flags = (...typed: string[]): Parameters<typeof commandLimitsOf>[0] => new Command().exitOverride().configureOutput({ writeErr: () => {} }).option(...COMMAND_MINUTES).option(...COMMAND_OUTPUT_KB).parse(typed, { from: "user" }).opts();

test("a chat hands on only what differs from AMC's own numbers", () => {
  expect(programOptions("anthropic", { "chat.command-time": 5, "chat.command-output": "16" })).toEqual({ maxRetries: 5, retryMaxProviderDelayMs: 60_000, commandMinutes: 5, commandOutputKb: 16 });
  expect(programOptions("ollama", { "chat.command-time": 10, "chat.command-output": "64" })).toEqual({ maxRetries: 5, retryMaxProviderDelayMs: 60_000 });
});

test("the options take the values of the settings and nothing else", () => {
  expect(commandLimitsOf(flags())).toEqual({});
  expect(commandLimitsOf(flags("--command-minutes", "3"))).toEqual({ commandLimits: { minutes: 3, outputKb: 64 } });
  expect(commandLimitsOf(flags("--command-output-kb", "32"))).toEqual({ commandLimits: { minutes: 10, outputKb: 32 } });
  for (const wrong of [["--command-minutes", "11"], ["--command-minutes", "0"], ["--command-minutes", "1.5"], ["--command-output-kb", "128"]]) expect(() => flags(...wrong), wrong.join(" ")).toThrow(/Choose/);
});

/** The time that the fence gets for a command that asks for `timeoutMs`, and what the AI reads when it ran out. */
async function times(limits: CommandLimits | undefined, timeoutMs?: number, more: Partial<ToolExecution> = {}): Promise<{ given: number; output: string }> {
  let given = 0;
  const tool = bashTool({ limits, hasJobs: () => true, runConfined: async (_, __, ms) => {
    given = ms;
    return { confined: true, backend: "seatbelt", failure: null, exitCode: 137, timedOut: true, stdout: "", stderr: "", writableRoots: [], treeExitProven: true } satisfies SandboxOutcome;
  } });
  const run = tool.body as (execution: Partial<ToolExecution>) => Promise<ToolBodyResult>;
  const { output } = await run({ workspace: at.project, name: "bash", agentId: "default", effectiveMode: "EXECUTE", rootCallId: "call", arguments: { command: "x", ...(timeoutMs === undefined ? {} : { timeoutMs }) }, ...more });
  return { given, output: String(output) };
}

test("the smaller number counts, and the AI hears why it got less than it asked for", async () => {
  initWorkspace({ workspacePath: at.project, agentId: "default", trustBoundaryMode: "isolated" });
  const three: CommandLimits = { minutes: 3, outputKb: 64 }, one: CommandLimits = { minutes: 1, outputKb: 64 }, minute = 60_000;
  expect((await times(undefined)).given).toBe(2 * minute);
  expect((await times(undefined, 10 * minute)).given).toBe(10 * minute);
  expect((await times(three)).given).toBe(2 * minute);
  expect((await times(one)).given).toBe(minute);
  expect(await times(three, 10 * minute)).toEqual({ given: 3 * minute, output: expect.stringContaining("[amc: stopped after 3 minutes, the longest time in this chat. A command that needs longer can be started with job_start.]") as string });
  expect((await times(three, minute)).output).toContain("[amc: stopped after 1 minute. A command");
  expect((await times(one, undefined, { background: { timeoutMs: 30 * minute } })).given, "a command in the background").toBe(30 * minute);
  checks.running.add("check");
  expect((await times(one, 9 * minute, { rootCallId: "check" })).given, "a check of the workspace").toBe(9 * minute);
});

test("a smaller output keeps its start and its end", async () => {
  const dir = mkdtempSync(join(tmpdir(), "amc-output-")), run = async (limits?: CommandLimits) => {
    const body = bashTool({ limits }).body as (execution: Partial<ToolExecution>) => Promise<ToolBodyResult>;
    return String((await body({ workspace: dir, name: "bash", agentId: "default", effectiveMode: "EXECUTE", rootCallId: "call", arguments: { command: "echo first; head -c 40000 /dev/zero | tr '\\0' x; echo last" } })).output);
  };
  try {
    expect((await run()).length).toBeGreaterThan(40_000);
    const cut = await run({ minutes: 10, outputKb: 16 });
    expect(cut.length).toBeLessThan(17_000);
    expect(cut).toMatch(/^first\n[\s\S]*last\n[\s\S]*the cap is 16000 per stream/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
}, 30_000);
