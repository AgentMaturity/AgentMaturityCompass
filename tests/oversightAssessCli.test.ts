import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Command } from "commander";
import { expect, it, vi } from "vitest";
import * as fatalDiagnostic from "../src/runtime/fatalDiagnostic.js";

it("amc oversight assess exits successfully only after the agent has diagnostic oversight evidence", async () => {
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

    const { initWorkspace } = await import("../src/workspace.js");
    const { installObservedRun } = await import("./helpers/actionPolicyFixtures.js");
    initWorkspace({ workspacePath: workspace, trustBoundaryMode: "isolated" });
    const run = installObservedRun(workspace, "default");
    output.mockClear();
    process.exitCode = 0;
    await program.parseAsync(process.argv);
    expect(JSON.parse(output.mock.calls[0]![0])).toMatchObject({ agentId: "default", outcome: "measured", runId: run.runId, overallScore: 100 });
    expect(process.exitCode).toBe(0);
  } finally {
    process.exitCode = previousExitCode;
    process.argv = previousArgv;
    process.chdir(previousCwd);
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    rmSync(workspace, { recursive: true, force: true });
  }
}, 120_000);
