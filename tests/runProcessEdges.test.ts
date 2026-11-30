import { tmpdir } from "node:os";
import { describe, expect, it } from "vitest";
import { runProcess } from "../src/exec/runProcess.js";
import type { ProcessSpec } from "../src/exec/processTypes.js";

/**
 * P4.2: the one spawn path. A spec without a program or a usable grace window is refused before anything runs; a
 * write to a child that has closed its input answers false instead of throwing; and a process outside the tracked
 * group that keeps the output pipes open cannot hold the result open past the drain window.
 */
const spec = (over: Partial<ProcessSpec>): ProcessSpec => ({ argv: [process.execPath, "-e", ""], cwd: tmpdir(), env: { PATH: process.env.PATH ?? "" },
  stdin: "ignore", stdout: "capture", stderr: "capture", maxCaptureBytes: 10_000, scrubValues: [], graceMs: 200, ...over });

describe("runProcess", () => {
  it("refuses a spec with no program or an unusable grace window before spawning", () => {
    expect(() => runProcess(spec({ argv: [] }))).toThrow("a process spec needs a program at argv[0]");
    expect(() => runProcess(spec({ argv: [""] }))).toThrow("a process spec needs a program at argv[0]");
    expect(() => runProcess(spec({ graceMs: 0 }))).toThrow("graceMs must be a positive, finite number of milliseconds");
    expect(() => runProcess(spec({ graceMs: Number.NaN }))).toThrow("graceMs must be a positive, finite number of milliseconds");
  });

  it("answers false for a write the child never received, without an unhandled pipe error", async () => {
    const running = runProcess(spec({ argv: [process.execPath, "-e", "process.stdin.destroy(); setTimeout(() => {}, 300)"], stdin: "pipe" }));
    await new Promise((resolve) => setTimeout(resolve, 150));
    const answers: boolean[] = [];
    for (let index = 0; index < 8; index += 1) answers.push(await running.write(Buffer.alloc(256 * 1024, 0x61)));
    expect(answers).toContain(false);
    running.endStdin();
    expect((await running.done).exitCode).toBe(0);
    expect(await running.write(Buffer.from("late"))).toBe(false);
  });

  it.skipIf(process.platform === "win32")("does not let a process outside the reaped group hold the output open", async () => {
    const grandchild = "require('node:child_process').spawn(process.execPath, ['-e', 'setTimeout(() => {}, 3000)'], { detached: true, stdio: ['ignore', 'inherit', 'inherit'] }).unref()";
    const started = Date.now();
    const outcome = await runProcess(spec({ argv: [process.execPath, "-e", grandchild], reapOnExit: true })).done;
    expect(outcome.exitCode).toBe(0);
    expect(Date.now() - started).toBeLessThan(2_500);
  });
});
