import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { bashTool } from "../src/tools/builtin/bashTool.js";
import type { SandboxOutcome } from "../src/sandbox/sandboxTypes.js";

/**
 * What the model is told about a shell call's end: dropped output, a timeout (killed, or only timed out), and the
 * background processes AMC stopped. The confined launcher is a stand-in that returns a chosen outcome; the host path runs
 * a real /bin/sh.
 */
let workspace: string;
beforeEach(() => { workspace = realpathSync(mkdtempSync(join(tmpdir(), "amc-bash-outcomes-"))); });
afterEach(() => { rmSync(workspace, { recursive: true, force: true }); });

type Body = (execution: Record<string, unknown>) => Promise<{ ok: boolean; output: string; exitCode: number | null; timedOut?: boolean }>;
const run = (tool: ReturnType<typeof bashTool>, args: Record<string, unknown>) =>
  (tool.body as unknown as Body)({ workspace, arguments: args, effectiveMode: "EXECUTE", agentId: "agent", name: "bash" });
const confined = (outcome: Partial<SandboxOutcome>) => bashTool({ runConfined: async () => ({ confined: true, backend: "macos-seatbelt", failure: null, exitCode: 0,
  timedOut: false, stdout: "", stderr: "", writableRoots: [], treeExitProven: true, ...outcome } as SandboxOutcome) });

describe("confined shell outcomes", () => {
  it("says how much output was dropped, and that a timed-out tree was killed", async () => {
    const result = await run(confined({ stdout: "head", droppedBytes: 512, timedOut: true, exitCode: 137 }), { command: "yes", timeoutMs: 50 });
    expect(result).toEqual({ ok: false, exitCode: 137, timedOut: true,
      output: "head\n[amc: 512 bytes of output not shown; head and tail retained; the cap is 64000 per stream]\n[amc: stopped after 0.05 seconds.]\n[amc: exit 137]" });
  });

  it("says what helps when a command needs longer, only where the AI may start one in the background", async () => {
    const slow = { confined: true, backend: "macos-seatbelt", failure: null, exitCode: 137, timedOut: true, stdout: "", stderr: "", writableRoots: [], treeExitProven: true } as unknown as SandboxOutcome;
    const asked: number[] = [];
    const tool = (hasJobs: boolean) => bashTool({ hasJobs: () => hasJobs, runConfined: async (_execution, _command, timeoutMs) => { asked.push(timeoutMs); return slow; } });
    expect((await run(tool(true), { command: "x" })).output).toContain("[amc: stopped after 2 minutes. A command that needs longer can be started with job_start.]");
    expect((await run(tool(false), { command: "x" })).output).toContain("[amc: stopped after 2 minutes.]");
    const background = await (tool(true).body as unknown as Body)({ workspace, arguments: { command: "x" }, effectiveMode: "EXECUTE", agentId: "agent", name: "bash", background: { timeoutMs: 1_800_000 } });
    expect(background.output).toContain("[amc: stopped after 30 minutes.]");
    expect(asked).toEqual([120_000, 120_000, 1_800_000]);
    const left = bashTool({ hasJobs: () => true, runConfined: async () => ({ ...slow, exitCode: 0, timedOut: false, leftoverCleanup: { count: 1, requested: true, groupGone: () => true } }) as never });
    expect((await run(left, { command: "x &" })).output).toBe("Stopped 1 background process. Use job_start for long-running work.");
  });

  it("names one stopped background process, or how many", async () => {
    const one = await run(confined({ leftoverCleanup: { count: 1, requested: true, groupGone: () => true } as never }), { command: "x" });
    expect(one.output).toBe("Stopped 1 background process. Use a terminal session for long-running work.");
    const many = await run(confined({ leftoverCleanup: { count: 3, requested: true, groupGone: () => true } as never }), { command: "x" });
    expect(many.output).toBe("Stopped 3 background processes. Use a terminal session for long-running work.");
  });
});

describe.skipIf(process.platform === "win32")("host shell outcomes", () => {
  it("stops a background process the command left, records the cleanup, and says so", async () => {
    const recordCleanup = vi.fn();
    const result = await run(bashTool({ recordCleanup }), { command: "sleep 30 & echo started" });
    expect(result.output).toBe("started\n\nStopped some background processes. Use a terminal session for long-running work.");
    expect(recordCleanup).toHaveBeenCalledTimes(1);
    expect(recordCleanup.mock.calls[0]![2]).toBe(true);
    expect(result.ok).toBe(true);
  });

  it("says a command that ran past its deadline was killed", async () => {
    const result = await run(bashTool(), { command: "sleep 30", timeoutMs: 100 });
    expect(result.timedOut).toBe(true);
    expect(result.ok).toBe(false);
    expect(result.output).toContain("[amc: stopped after 0.1 seconds.]");
  });
});
