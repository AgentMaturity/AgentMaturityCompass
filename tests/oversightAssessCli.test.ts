import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Command } from "commander";
import { expect, it, vi, type MockInstance } from "vitest";
import * as fatalDiagnostic from "../src/runtime/fatalDiagnostic.js";

function memoryCommand(program: Command, output: MockInstance<typeof console.log>) {
  return async (agentId: string, json: boolean) => {
    output.mockClear();
    process.exitCode = 0;
    await program.parseAsync(["memory", "assess", agentId, ...(json ? ["--json"] : [])], { from: "user" });
    return output.mock.calls.map(args => args.join(" ")).join("\n");
  };
}

async function checkMissingMemory(memory: ReturnType<typeof memoryCommand>) {
  expect(JSON.parse(await memory("default", true))).toMatchObject({ outcome: "not_evaluated", overallScore: null, agentId: "default" });
  expect(process.exitCode).toBe(1);
  const hostileId = "absent\u009b\u202e";
  const unknown = await memory(hostileId, true);
  expect(JSON.parse(unknown)).toMatchObject({ outcome: "unknown_agent", agentId: hostileId });
  expect(unknown).not.toMatch(/[\u009b\u202e]/);
  expect(process.exitCode).toBe(1);
  const refusal = await memory(hostileId, false);
  expect(refusal).toMatch(/agent not found/i);
  expect(refusal).not.toMatch(/[\u009b\u202e]/);
  expect(await memory("default", false)).toMatch(/no .*evidence/i);
}

it("each assessment exits successfully only after the agent has relevant diagnostic evidence", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "amc-oversight-cli-"));
  const previousCwd = process.cwd(), previousArgv = process.argv, previousExitCode = process.exitCode;
  try {
    process.chdir(workspace);
    vi.stubEnv("HOME", workspace);
    vi.stubEnv("AMC_HOME", join(workspace, "amc-home"));
    vi.stubEnv("AMC_NO_AUTO_REBUILD", "1");
    process.argv = [process.execPath, fileURLToPath(new URL("../src/cli.ts", import.meta.url)), "oversight", "assess", "default", "--json"];
    process.exitCode = 0;
    vi.spyOn(fatalDiagnostic, "installFatalHandlers").mockImplementation(() => {});
    const output = vi.spyOn(console, "log").mockImplementation(() => {});
    // cli.ts starts Commander when imported. Await the real parse, including its async action and hooks.
    const parse = vi.spyOn(Command.prototype, "parseAsync");
    await import("../src/cli.js");
    expect(parse).toHaveBeenCalledTimes(1);
    const program: Command = await parse.mock.results[0]!.value;
    expect(JSON.parse(output.mock.calls[0]![0])).toMatchObject({ agentId: "default", outcome: "not_evaluated", overallScore: null });
    expect(process.exitCode).toBe(1);

    const memory = memoryCommand(program, output);
    await checkMissingMemory(memory);

    const { initWorkspace } = await import("../src/workspace.js");
    const { installObservedRun } = await import("./helpers/actionPolicyFixtures.js");
    initWorkspace({ workspacePath: workspace, trustBoundaryMode: "isolated" });
    const run = installObservedRun(workspace, "default");
    output.mockClear();
    process.exitCode = 0;
    await program.parseAsync(process.argv);
    expect(JSON.parse(output.mock.calls[0]![0])).toMatchObject({ agentId: "default", outcome: "measured", runId: run.runId, overallScore: 100 });
    expect(process.exitCode).toBe(0);
    expect(JSON.parse(await memory("default", true))).toMatchObject({ agentId: "default", outcome: "measured",
      overallScore: 100, runId: run.runId, claimKind: "self_reported", statusDimensions: { result: "not_evaluated" }, claimLabel: expect.stringMatching(/^Claim:/) });
    expect(process.exitCode).toBe(0);
    expect(await memory("default", false)).toMatch(/Overall:\s+100\/100 \(measured score without a pass\/fail threshold\)/);
  } finally {
    process.exitCode = previousExitCode;
    process.argv = previousArgv;
    process.chdir(previousCwd);
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    rmSync(workspace, { recursive: true, force: true });
  }
}, 120_000);
