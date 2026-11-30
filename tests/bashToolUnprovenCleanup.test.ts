import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";

/**
 * A host shell whose leftover background processes could not be proven gone fails the call (never "ok" over processes
 * that may still be running), after recording the cleanup it asked for. The process runner is a stand-in that reports
 * that outcome, which a real kernel gives only when the group outlives its kill.
 */
vi.mock("../src/exec/runProcess.js", () => ({
  runProcess: () => ({ pid: 1, terminate: () => undefined, write: async () => false, endStdin: () => undefined,
    done: Promise.resolve({ exitCode: 0, signal: null, terminatedBy: null, treeExitProven: false, pid: 1, durationMs: 1,
      leftoverCleanup: { count: null, requested: true, groupGone: () => false },
      stdout: { text: "partial", totalBytes: 7, droppedBytes: 0 }, stderr: { text: "", totalBytes: 0, droppedBytes: 0 } }) })
}));
const { bashTool } = await import("../src/tools/builtin/bashTool.js");

describe("bash host cleanup that cannot be confirmed", () => {
  it("records the cleanup and fails the call", async () => {
    const workspace = realpathSync(mkdtempSync(join(tmpdir(), "amc-bash-unproven-")));
    try {
      const recordCleanup = vi.fn();
      const body = bashTool({ recordCleanup }).body as unknown as (execution: Record<string, unknown>) => Promise<unknown>;
      await expect(body({ workspace, arguments: { command: "sleep 30 &" }, effectiveMode: "EXECUTE", agentId: "agent", name: "bash" }))
        .rejects.toThrow("Shell process-group cleanup could not be confirmed.\npartial");
      expect(recordCleanup).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ requested: true }), false);
    } finally { rmSync(workspace, { recursive: true, force: true }); }
  });
});
