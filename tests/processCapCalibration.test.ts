import { execFileSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test, vi } from "vitest";

const calibration = vi.hoisted(() => ({ notEnforced: false, zshFails: false, proc: null as Record<string, string | null> | null }));
vi.mock("node:child_process", async (original) => {
  const actual = await original<typeof import("node:child_process")>();
  return { ...actual, execFileSync: ((file: string, ...rest: unknown[]) => {
    if (file === "/bin/zsh" && calibration.zshFails) throw Object.assign(new Error("timed out"), { code: "ETIMEDOUT" });
    return (actual.execFileSync as (...args: unknown[]) => unknown)(file, ...rest);
  }) as typeof actual.execFileSync };
});
// A fake /proc for the Linux count; every other path reaches the real filesystem.
vi.mock("node:fs", async (original) => {
  const actual = await original<typeof import("node:fs")>();
  const fake = () => calibration.proc;
  return { ...actual,
    readdirSync: ((path: string, ...rest: unknown[]) => path === "/proc" && fake() ? Object.keys(fake()!).map(key => key.split("/")[0]) : (actual.readdirSync as (...args: unknown[]) => unknown)(path, ...rest)) as typeof actual.readdirSync,
    readFileSync: ((path: string, ...rest: unknown[]) => {
      if (typeof path === "string" && path.startsWith("/proc/") && fake()) {
        const status = fake()![path.slice("/proc/".length, -"/status".length)];
        if (status === null || status === undefined) throw Object.assign(new Error("gone"), { code: "ENOENT" });
        return status;
      }
      return (actual.readFileSync as (...args: unknown[]) => unknown)(path, ...rest);
    }) as typeof actual.readFileSync };
});
vi.mock("../src/sandbox/processCap.js", async (original) => {
  const actual = await original<typeof import("../src/sandbox/processCap.js")>();
  return { ...actual, processLimit: (max: number, calibrate?: () => number) => calibration.notEnforced ? actual.limitFromCalibration(1, max) : actual.processLimit(max, calibrate) };
});

const { ProcessCapUnavailable, limitFromCalibration, processLimit, withProcessLimit } = await import("../src/sandbox/processCap.js");
const { seatbeltNativeShell } = await import("../src/sandbox/seatbeltNativeShell.js");

const darwin = process.platform === "darwin";
const asRoot = process.geteuid?.() === 0;

afterEach(() => { calibration.notEnforced = false; calibration.zshFails = false; calibration.proc = null; vi.restoreAllMocks(); });

test("on Linux the limit is the user's thread count from /proc plus the allowance; other users, non-pids and exited tasks are not counted", () => {
  vi.spyOn(process, "platform", "get").mockReturnValue("linux");
  const uid = process.getuid!();
  calibration.proc = { "10": `Name:\tsh\nUid:\t${uid}\t${uid}\t${uid}\t${uid}\nThreads:\t1\n`, "11": `Uid:\t${uid}\t${uid}\t${uid}\t${uid}\nThreads:\t7\n`,
    "12": `Uid:\t${uid + 1}\t0\t0\t0\nThreads:\t50\n`, "13": `Uid:\t${uid}\t${uid}\t${uid}\t${uid}\n`, "14": null, "self": "ignored" };
  expect(processLimit(16, () => { throw new Error("Linux does not calibrate"); })).toBe(1 + 7 + 1 + 16);
});

describe("the native shell's process cap is measured from the kernel", () => {
  test("the limit is the kernel's charged count (calibration minus the subshell and its child) plus the allowance", () => {
    expect(limitFromCalibration(450, 16)).toBe(464);
    expect(limitFromCalibration(4, 1)).toBe(3);
  });

  test("a calibration below 4 means no fork was ever stopped, so the cap is refused as not enforced", () => {
    for (const smallest of [1, 3, Number.NaN, 2.5]) {
      expect(() => limitFromCalibration(smallest, 16)).toThrow(ProcessCapUnavailable);
    }
    expect(() => limitFromCalibration(1, 16)).toThrow("The kernel did not enforce RLIMIT_NPROC on this OS");
  });

  test("the cap is applied inside the sandbox before exec, and a shell that cannot set it runs nothing", () => {
    expect(withProcessLimit(464, ["/bin/echo", "hi"])).toEqual(["/bin/sh", "-c",
      'ulimit -u "$1" 2>/dev/null || ulimit -p "$1" 2>/dev/null || { echo "amc: the process limit could not be applied; the command did not run" >&2; exit 125; }; shift; exec "$@"',
      "amc-process-cap", "464", "/bin/echo", "hi"]);
  });

  test("without a POSIX user id there is no cap to compute", () => {
    const getuid = vi.spyOn(process, "getuid").mockReturnValue(undefined as unknown as number);
    try { expect(() => processLimit(16, () => 100)).toThrow("needs a POSIX user id"); } finally { getuid.mockRestore(); }
  });

  (darwin ? test : test.skip)("on macOS the limit comes from the injected kernel calibration, not from ps", () => {
    expect(processLimit(16, () => 100)).toBe(114);
    expect(() => processLimit(16, () => 1)).toThrow(ProcessCapUnavailable);
    expect(() => processLimit(0, () => 100)).toThrow("positive allowance");
  });

  (darwin ? test : test.skip)("on macOS a calibration that cannot run refuses the cap with its own named reason", () => {
    calibration.zshFails = true;
    expect(() => processLimit(16)).toThrow(ProcessCapUnavailable);
    expect(() => processLimit(16)).toThrow("The kernel's process count could not be measured");
  });

  (darwin && !asRoot ? test : test.skip)("on macOS (not as root) the real calibration either proves enforcement at no more than the ps count or says it is not enforced", () => {
    const listed = execFileSync("/bin/ps", ["-U", String(process.getuid!()), "-o", "pid="], { encoding: "utf8" }).split("\n").filter(line => line.trim()).length;
    let smallest: number | "not-enforced";
    try { smallest = processLimit(1) - 1 + 2; } catch (error) { expect(error).toBeInstanceOf(ProcessCapUnavailable); smallest = "not-enforced"; }
    if (smallest !== "not-enforced") {
      expect(smallest).toBeGreaterThanOrEqual(4);
      // ps lists processes the kernel does not charge (persona processes), never fewer; a few may start meanwhile.
      expect(smallest).toBeLessThanOrEqual(listed + 8);
    }
  });

  (darwin && !asRoot ? test : test.skip)("on macOS (not as root) a kernel that does not enforce RLIMIT_NPROC makes the shell refuse with a named reason before launch", async () => {
    calibration.notEnforced = true;
    const workspace = realpathSync(mkdtempSync(join(tmpdir(), "amc-proccap-")));
    try {
      const outcome = await seatbeltNativeShell().run(["/usr/bin/true"], workspace, { writableRoots: [], timeoutMs: 5_000, maxProcesses: 16 });
      expect(outcome.confined).toBe(false);
      expect(outcome.exitCode).toBeNull();
      expect(outcome.failure).toEqual({ kind: "unavailable", reason: "The kernel did not enforce RLIMIT_NPROC on this OS, so the signed process cap cannot be applied; the command did not run." });
      expect(outcome.enforcement).toBeUndefined();
    } finally { rmSync(workspace, { recursive: true, force: true }); }
  });
});
