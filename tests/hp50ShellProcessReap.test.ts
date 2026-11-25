import { execFileSync, spawn, spawnSync, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { closeSync, existsSync, mkdtempSync, openSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { runProcess } from "../src/exec/runProcess.js";
import { seatbeltNativeShell } from "../src/sandbox/seatbeltNativeShell.js";

vi.mock("node:child_process", async load => {
  const actual = await load<typeof import("node:child_process")>();
  return { ...actual, spawn: vi.fn(actual.spawn), spawnSync: vi.fn(actual.spawnSync), execFileSync: vi.fn(actual.execFileSync) };
});

const alive = (pid: number): boolean => {
  try { return process.kill(pid, 0); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ESRCH") return false;
    throw error;
  }
};

describe.skipIf(process.platform === "win32")("one-shot shell process cleanup", () => {
  it("spawns the launcher directly and records no leftover cleanup for a clean call", async () => {
    const cwd = mkdtempSync(join(tmpdir(), "amc-hp50-"));
    const command = 'printf "%s:%s" "$$" "$PPID"';
    vi.mocked(spawn).mockClear();
    vi.mocked(spawnSync).mockClear();
    vi.mocked(execFileSync).mockClear();
    try {
      const running = runProcess({
        argv: ["/bin/sh", "-c", command], cwd, env: {}, stdin: "ignore", stdout: "capture", stderr: "capture",
        maxCaptureBytes: 1024, scrubValues: [], graceMs: 150, timeoutMs: 3000, reapOnExit: true
      });
      const outcome = await running.done;
      expect(spawn).toHaveBeenCalledTimes(1);
      expect(spawnSync).not.toHaveBeenCalled();
      expect(execFileSync).not.toHaveBeenCalled();
      expect(vi.mocked(spawn).mock.calls[0]?.[0]).toBe("/bin/sh");
      expect(vi.mocked(spawn).mock.calls[0]?.slice(1)).toEqual([
        ["-c", command], expect.objectContaining({ detached: true, stdio: ["ignore", "pipe", "pipe"] })
      ]);
      expect(outcome.stdout.text).toBe(`${running.pid}:${process.pid}`);
      expect(outcome.treeExitProven).toBe(true);
      expect(outcome.leftoverCleanup).toBeUndefined();
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  });

  it("does not report cleanup as proven when the group keeps answering its liveness probe", async () => {
    const cwd = mkdtempSync(join(tmpdir(), "amc-hp50-"));
    const kill = process.kill;
    let group: number | null = null;
    const probe = vi.spyOn(process, "kill").mockImplementation((pid, signal) =>
      (group !== null && pid === -group) ? true : kill(pid, signal));
    try {
      const running = runProcess({
        argv: ["/bin/sh", "-c", "exit 0"], cwd, env: {}, stdin: "ignore", stdout: "capture", stderr: "capture",
        maxCaptureBytes: 1024, scrubValues: [], graceMs: 30, timeoutMs: 3000, reapOnExit: true
      });
      group = running.pid;
      const outcome = await running.done;
      expect(group).not.toBeNull();
      expect(probe).toHaveBeenCalledWith(-group!, 0);
      expect(probe).toHaveBeenCalledWith(-group!, "SIGKILL");
      expect(outcome.treeExitProven).toBe(false);
      expect(outcome.leftoverCleanup).toBeDefined();
    } finally {
      probe.mockRestore();
      rmSync(cwd, { recursive: true, force: true });
    }
  });

  it.each([0, 1, process.pid, process.ppid])("refuses to observe or signal unsafe group id %i", async pid => {
    const { ownProcessGroup } = await import("../src/exec/processTree.js");
    const kill = vi.spyOn(process, "kill").mockReturnValue(true);
    const childKill = vi.fn();
    try {
      const group = ownProcessGroup({ pid, kill: childKill } as unknown as ChildProcess);
      expect(group.observe()).toBeUndefined();
      group.signal("SIGTERM");
      expect(group.stopRequested).toBe(false);
      expect(kill).not.toHaveBeenCalled();
      expect(childKill).not.toHaveBeenCalled();
    } finally {
      kill.mockRestore();
    }
  });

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

  it("leaves an independently owned process group live and never probes a retired group", async () => {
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
        expect(outcome.leftoverCleanup?.groupGone()).toBe(true);
        expect(probe).not.toHaveBeenCalled();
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

  it("keeps deadline escalation scheduled after the launcher exits and its capture pipes close", async () => {
    const cwd = mkdtempSync(join(tmpdir(), "amc-hp50-"));
    const marker = join(cwd, "child.pid");
    const timeoutMs = 600;
    const graceMs = 400;
    const source = '/bin/sh -c \'trap "" TERM; echo "$$" > child.pid; exec /bin/sleep 6\' </dev/null >/dev/null 2>&1 & wait';
    try {
      const outcome = await runProcess({
        argv: ["/bin/sh", "-c", source], cwd, env: {}, stdin: "ignore", stdout: "capture", stderr: "capture",
        maxCaptureBytes: 1024, scrubValues: [], graceMs, timeoutMs, reapOnExit: true
      }).done;
      const leaf = Number(readFileSync(marker, "utf8"));
      expect(leaf).toBeGreaterThan(1);
      expect(outcome.terminatedBy).toBe("timeout");
      expect(outcome.signal).toBe("SIGTERM");
      expect(alive(leaf)).toBe(false);
      expect(outcome.treeExitProven).toBe(true);
      expect(outcome.durationMs).toBeGreaterThan(timeoutMs + 250);
      expect(outcome.durationMs).toBeLessThan(timeoutMs + graceMs + 750);
    } finally {
      if (existsSync(marker)) {
        const leaf = Number(readFileSync(marker, "utf8"));
        if (leaf > 1 && alive(leaf)) process.kill(leaf, "SIGKILL");
      }
      rmSync(cwd, { recursive: true, force: true });
    }
  });

  it.each(["timeout", "abort"] as const)("escalates after %s when its stopped launcher ignores TERM", async reason => {
    const cwd = mkdtempSync(join(tmpdir(), "amc-hp50-"));
    const marker = join(cwd, "child.pid");
    const abort = new AbortController();
    const timeoutMs = reason === "timeout" ? 600 : 3000;
    const graceMs = 150;
    const stopBudget = (reason === "abort" ? 0 : timeoutMs) + graceMs + 750;
    const running = runProcess({
      argv: ["/bin/sh", "-c", 'trap "" TERM; /bin/sleep 8 & printf "%s:%s" "$$" "$!" > child.pid; wait'],
      cwd, env: {}, stdin: "ignore", stdout: "capture", stderr: "capture", maxCaptureBytes: 1024,
      scrubValues: [], graceMs, timeoutMs, reapOnExit: true, signal: abort.signal
    });
    let fixtureDeadline: ReturnType<typeof setTimeout> | undefined;
    try {
      await vi.waitFor(() => expect(existsSync(marker)).toBe(true));
      process.kill(running.pid!, "SIGSTOP");
      if (reason === "abort") abort.abort();
      const deadline = new Promise<never>((_, reject) => {
        fixtureDeadline = setTimeout(() => reject(new Error("The stopped fixture exceeded its cleanup deadline.")), stopBudget);
      });
      const outcome = await Promise.race([running.done, deadline]);
      const [launcher, leaf] = readFileSync(marker, "utf8").split(":").map(Number);
      expect(launcher).toBe(running.pid);
      expect(alive(launcher!)).toBe(false);
      expect(alive(leaf!)).toBe(false);
      expect(outcome.terminatedBy).toBe(reason === "abort" ? "cancel" : "timeout");
      expect(outcome.signal).toBe("SIGKILL");
      expect(outcome.treeExitProven).toBe(true);
      expect(outcome.durationMs).toBeLessThan(stopBudget);
    } finally {
      clearTimeout(fixtureDeadline);
      abort.abort();
      if (existsSync(marker)) {
        for (const pid of readFileSync(marker, "utf8").split(":").map(Number)) {
          if (pid > 1 && alive(pid)) process.kill(pid, "SIGKILL");
        }
      }
      await running.done;
      rmSync(cwd, { recursive: true, force: true });
    }
  });
});

// Runs wherever Seatbelt can confine (as tests/containment/escapeSuite.test.ts does); it was opt-in and so never ran.
const realSeatbelt = process.platform === "darwin" && seatbeltNativeShell().available().ok;

describe.skipIf(!realSeatbelt)("one-shot shell cleanup in real Seatbelt (macOS with sandbox-exec only)", () => {
  it("keeps AMC outside the confined launcher group and reaps it by the deadline", async () => {
    const cwd = realpathSync(mkdtempSync(join(tmpdir(), "amc-hp50-seatbelt-")));
    const marker = join(cwd, "child.pid");
    const abort = new AbortController();
    const timeoutMs = 1500;
    vi.mocked(spawn).mockClear();
    const started = Date.now();
    const done = seatbeltNativeShell().run([
      "/bin/sh", "-c", 'trap "" TERM; printf "%s:%s" "$$" "$PPID" > child.pid; exec /bin/sleep 8'
    ], cwd, { writableRoots: [cwd], timeoutMs, signal: abort.signal });
    try {
      const value = await vi.waitFor(() => {
        const row = readFileSync(marker, "utf8");
        expect(row).toMatch(/^\d+:\d+$/u);
        return row;
      });
      const [pid, ppid] = value.split(":").map(Number);
      const groupId = (id: number): number => Number(execFileSync("/bin/ps", ["-o", "pgid=", "-p", String(id)], { encoding: "utf8" }));
      expect(vi.mocked(spawn).mock.calls.map(([program]) => program)).toEqual(["/usr/bin/sandbox-exec"]);
      expect(ppid).toBe(process.pid);
      expect(groupId(pid!)).toBe(pid);
      expect(groupId(pid!)).not.toBe(groupId(process.pid));
      const outcome = await done;
      expect(outcome).toMatchObject({ confined: true, timedOut: true, treeExitProven: true, failure: null });
      expect(alive(pid!)).toBe(false);
      expect(Date.now() - started).toBeLessThan(timeoutMs + 2000 + 750);
    } finally {
      abort.abort();
      await done;
      if (existsSync(marker)) {
        const pid = Number(readFileSync(marker, "utf8").split(":")[0]);
        if (pid > 1 && alive(pid)) process.kill(pid, "SIGKILL");
      }
      rmSync(cwd, { recursive: true, force: true });
    }
  });
});
