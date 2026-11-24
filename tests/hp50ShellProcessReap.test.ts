import { spawn } from "node:child_process";
import { once } from "node:events";
import { closeSync, existsSync, mkdtempSync, openSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { runProcess } from "../src/exec/runProcess.js";

const alive = (pid: number): boolean => {
  try { return process.kill(pid, 0); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ESRCH") return false;
    throw error;
  }
};

describe.skipIf(process.platform === "win32")("one-shot shell process cleanup", () => {
  it.each(["ordinary", "ignores TERM", "holds capture pipes"] as const)("reaps background work on command exit (%s)", async kind => {
    const cwd = mkdtempSync(join(tmpdir(), "amc-hp50-"));
    const source = kind === "holds capture pipes" ? '/bin/sleep 8 & echo "$!" > child.pid' : kind === "ordinary"
      ? '/bin/sleep 8 </dev/null >/dev/null 2>&1 & echo "$!" > child.pid'
      : '/bin/sh -c \'trap "" TERM; echo ready > ready; exec /bin/sleep 8\' </dev/null >/dev/null 2>&1 & echo "$!" > child.pid; while [ ! -f ready ]; do /bin/sleep 0.01; done';
    const spec = {
      argv: ["/bin/sh", "-c", source], cwd, env: {}, stdin: "ignore", stdout: "capture", stderr: "capture",
      maxCaptureBytes: 1_024, scrubValues: [], graceMs: 150, timeoutMs: 3_000, reapOnExit: true
    } as const;
    let pid: number | undefined;
    try {
      const outcome = await runProcess(spec).done;
      pid = Number(readFileSync(join(cwd, "child.pid"), "utf8"));
      expect(pid).toBeGreaterThan(1);
      expect(outcome.exitCode).toBe(0);
      expect(outcome.terminatedBy).toBeNull();
      expect(alive(pid)).toBe(false);
      expect(outcome.treeExitProven).toBe(true);
      expect(outcome.leftoverCleanup?.requested).toBe(true);
    } finally {
      if (pid === undefined && existsSync(join(cwd, "child.pid"))) pid = Number(readFileSync(join(cwd, "child.pid"), "utf8"));
      if (pid !== undefined && pid > 1 && alive(pid)) process.kill(pid, "SIGKILL");
      rmSync(cwd, { recursive: true, force: true });
    }
  });

  it("leaves an independently owned process group live and only probes a retired group", async () => {
    const cwd = mkdtempSync(join(tmpdir(), "amc-hp50-"));
    const outside = spawn("/bin/sleep", ["8"], { detached: true, stdio: "ignore" });
    const exited = once(outside, "close");
    try {
      await once(outside, "spawn");
      const outcome = await runProcess({
        argv: ["/bin/sh", "-c", "/bin/sleep 4 </dev/null >/dev/null 2>&1 &"], cwd, env: {},
        stdin: "ignore", stdout: "capture", stderr: "capture", maxCaptureBytes: 1024, scrubValues: [],
        graceMs: 150, timeoutMs: 3000, reapOnExit: true
      }).done;
      expect(outcome.treeExitProven).toBe(true);
      expect(alive(outside.pid!)).toBe(true);
      const probe = vi.spyOn(process, "kill").mockReturnValue(true);
      try {
        expect(outcome.leftoverCleanup?.groupGone()).toBe(false);
        expect(probe.mock.calls).toEqual([[-outcome.pid!, 0]]);
      } finally {
        probe.mockRestore();
      }
    } finally {
      outside.kill("SIGKILL");
      await exited;
      rmSync(cwd, { recursive: true, force: true });
    }
  });

  it("preserves the launcher's private descriptor mapping and command exit status", async () => {
    const cwd = mkdtempSync(join(tmpdir(), "amc-hp50-"));
    const statusPath = join(cwd, "status");
    const fd = openSync(statusPath, "wx", 0o600);
    try {
      const outcome = await runProcess({
        argv: ["/bin/sh", "-c", "test ! -e /dev/fd/4 || exit 6; printf status >&3; printf output; exit 7"], cwd, env: {},
        stdin: "ignore", stdout: "capture", stderr: "capture", maxCaptureBytes: 1024, scrubValues: [],
        graceMs: 150, timeoutMs: 3000, reapOnExit: true, extraFds: [fd]
      }).done;
      expect(readFileSync(statusPath, "utf8")).toBe("status");
      expect(outcome.stdout.text).toBe("output");
      expect(outcome.exitCode).toBe(7);
      expect(outcome.treeExitProven).toBe(true);
    } finally {
      closeSync(fd);
      rmSync(cwd, { recursive: true, force: true });
    }
  });

  it("wakes its own stopped supervisor and escalates after abort when the command ignores TERM", async () => {
    const cwd = mkdtempSync(join(tmpdir(), "amc-hp50-"));
    const marker = join(cwd, "child.pid");
    const abort = new AbortController();
    const running = runProcess({
      argv: ["/bin/sh", "-c", 'trap "" TERM; echo "$$" > child.pid; exec /bin/sleep 8'],
      cwd, env: {}, stdin: "ignore", stdout: "capture", stderr: "capture", maxCaptureBytes: 1024,
      scrubValues: [], graceMs: 150, timeoutMs: 3000, reapOnExit: true, signal: abort.signal
    });
    try {
      await vi.waitFor(() => expect(existsSync(marker)).toBe(true));
      process.kill(running.pid!, "SIGSTOP");
      abort.abort();
      const outcome = await running.done;
      expect(alive(Number(readFileSync(marker, "utf8")))).toBe(false);
      expect(outcome.terminatedBy).toBe("cancel");
      expect(outcome.signal).toBe("SIGKILL");
      expect(outcome.leftoverCleanup?.requested).toBe(true);
    } finally {
      abort.abort();
      await running.done;
      if (existsSync(marker)) {
        const pid = Number(readFileSync(marker, "utf8"));
        if (pid > 1 && alive(pid)) process.kill(pid, "SIGKILL");
      }
      rmSync(cwd, { recursive: true, force: true });
    }
  });
});
