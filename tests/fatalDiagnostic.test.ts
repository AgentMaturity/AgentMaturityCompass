import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { fatalEventSeen, installFatalHandlers, setFatalShutdownHook, writeFatalDiagnostic } from "../src/runtime/fatalDiagnostic.js";

/** DXA-10: a fatal process event leaves a bounded diagnostic with the original stack, and the exit is nonzero. */
const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

function workspace(): string {
  const dir = mkdtempSync(join(tmpdir(), "amc-fatal-"));
  dirs.push(dir);
  mkdirSync(join(dir, ".amc"));
  return dir;
}

describe("fatal process diagnostics", () => {
  it("an unhandled rejection exits nonzero and leaves a diagnostic with the original stack and cause", () => {
    const cwd = workspace();
    const module = pathToFileURL(resolve("dist/runtime/fatalDiagnostic.js")).href;
    const script = `const m = await import(${JSON.stringify(module)}); m.installFatalHandlers();
      function deepFrame() { return Promise.reject(new Error("outer failure", { cause: new Error("root cause here") })); }
      deepFrame();`;
    const run = spawnSync(process.execPath, ["--input-type=module", "-e", script], { cwd, encoding: "utf8" });
    expect(run.status).toBe(1);
    expect(run.stderr).toContain("Unhandled rejection: outer failure");
    const dir = join(cwd, ".amc", "diagnostics");
    const files = readdirSync(dir);
    expect(files).toHaveLength(1);
    expect(run.stderr).toContain(join(dir, files[0]!));
    expect(statSync(join(dir, files[0]!)).mode & 0o077, "owner-only").toBe(0);
    const diagnostic = JSON.parse(readFileSync(join(dir, files[0]!), "utf8")) as { kind: string; error: { stack: string; cause: { message: string } } };
    expect(diagnostic.kind).toBe("unhandledRejection");
    expect(diagnostic.error.stack).toContain("deepFrame");
    expect(diagnostic.error.cause.message).toBe("root cause here");
  });

  // LIVE-RUNTIME-02: Studio registers its stop, so a crash closes the servers (and seals) before the exit.
  it("runs the registered stop once, waits for it, then exits 1; a second fatal event does not run it again", () => {
    const cwd = workspace();
    const marker = join(cwd, "stop-calls.txt");
    const module = pathToFileURL(resolve("dist/runtime/fatalDiagnostic.js")).href;
    const script = `const m = await import(${JSON.stringify(module)}); const fs = await import("node:fs"); m.installFatalHandlers();
      m.setFatalShutdownHook(async () => { fs.appendFileSync(${JSON.stringify(marker)}, "stop\\n"); await new Promise((r) => setTimeout(r, 200)); fs.appendFileSync(${JSON.stringify(marker)}, "stopped\\n"); }, 5000);
      Promise.reject(new Error("first failure")); Promise.reject(new Error("second failure"));`;
    const run = spawnSync(process.execPath, ["--input-type=module", "-e", script], { cwd, encoding: "utf8" });
    expect(run.status).toBe(1);
    expect(readFileSync(marker, "utf8")).toBe("stop\nstopped\n");
    expect(run.stderr).toContain("Unhandled rejection: first failure");
    expect(run.stderr).toContain("Unhandled rejection: second failure");
  });

  // Skeptic D5: with the real modules, an uncaught error during a stop that SIGTERM started exited 0.
  it("a crash during a signal-started Studio stop exits 1", () => {
    const cwd = workspace();
    const fatalModule = pathToFileURL(resolve("dist/runtime/fatalDiagnostic.js")).href;
    const shutdownModule = pathToFileURL(resolve("dist/studio/studioShutdown.js")).href;
    const script = `const m = await import(${JSON.stringify(fatalModule)}); const s = await import(${JSON.stringify(shutdownModule)});
      const { EventEmitter } = await import("node:events"); m.installFatalHandlers(); const signals = new EventEmitter();
      s.installStudioShutdown({ stop: () => new Promise((r) => setTimeout(r, 300)), signals, log: () => undefined });
      signals.emit("SIGTERM", "SIGTERM"); setTimeout(() => { throw new Error("crash while stopping"); }, 50); setInterval(() => {}, 1000);`;
    const run = spawnSync(process.execPath, ["--input-type=module", "-e", script], { cwd, encoding: "utf8", timeout: 10_000 });
    expect(run.stderr).toContain("Uncaught exception: crash while stopping");
    expect(run.status).toBe(1);
  });

  it("cuts a stop that never finishes off at its cap", () => {
    const cwd = workspace();
    const module = pathToFileURL(resolve("dist/runtime/fatalDiagnostic.js")).href;
    const script = `const m = await import(${JSON.stringify(module)}); m.installFatalHandlers();
      m.setFatalShutdownHook(() => new Promise(() => undefined), 300); Promise.reject(new Error("stuck"));`;
    const started = Date.now();
    const run = spawnSync(process.execPath, ["--input-type=module", "-e", script], { cwd, encoding: "utf8", timeout: 10_000 });
    expect(run.status).toBe(1);
    expect(Date.now() - started).toBeLessThan(5_000);
  });

  it("bounds what it writes: cause depth, aggregate members and field size", () => {
    const cwd = workspace();
    let error: Error = new Error("x".repeat(40_000));
    for (let depth = 0; depth < 20; depth += 1) error = new Error(`level ${depth}`, { cause: error });
    const aggregate = new AggregateError(Array.from({ length: 40 }, (_, index) => new Error(`member ${index}`)), "many", { cause: error });
    const path = writeFatalDiagnostic("uncaughtException", aggregate, cwd)!;
    const text = readFileSync(path, "utf8");
    expect(text.length).toBeLessThanOrEqual(70_000);
    const parsed = JSON.parse(text) as { error?: { errors: unknown[]; errorsOmitted: number }; truncated?: boolean };
    if (parsed.truncated !== true) {
      expect(parsed.error!.errors).toHaveLength(16);
      expect(parsed.error!.errorsOmitted).toBe(24);
    }
    expect(text).toContain("cause chain deeper than the bound");
  });

  describe("refuses a diagnostics directory someone else could have planted", () => {
    const outsideWorkspace = () => { const dir = mkdtempSync(join(tmpdir(), "amc-fatal-cwd-")); dirs.push(dir); return dir; };
    const tempBase = () => { const dir = mkdtempSync(join(tmpdir(), "amc-fatal-tmp-")); dirs.push(dir); return dir; };
    const perUser = (base: string) => join(base, `amc-diagnostics-${process.getuid?.() ?? "user"}`);

    it("uses a per-user 0700 temp directory outside a workspace", () => {
      const base = tempBase();
      const path = writeFatalDiagnostic("uncaughtException", new Error("x"), outsideWorkspace(), base)!;
      expect(path.startsWith(perUser(base))).toBe(true);
      expect(statSync(perUser(base)).mode & 0o777).toBe(0o700);
    });

    it("refuses a pre-planted symlink and writes nothing through it", () => {
      const base = tempBase(), target = tempBase();
      symlinkSync(target, perUser(base));
      expect(writeFatalDiagnostic("uncaughtException", new Error("x"), outsideWorkspace(), base)).toBeNull();
      expect(readdirSync(target)).toEqual([]);
    });

    it("refuses a symlinked workspace diagnostics directory", () => {
      const cwd = workspace(), target = tempBase();
      symlinkSync(target, join(cwd, ".amc", "diagnostics"));
      expect(writeFatalDiagnostic("uncaughtException", new Error("x"), cwd)).toBeNull();
      expect(readdirSync(target)).toEqual([]);
    });

    it.skipIf(process.getuid === undefined)("refuses a pre-created directory others can read or write", () => {
      const base = tempBase();
      mkdirSync(perUser(base));
      chmodSync(perUser(base), 0o777);
      expect(writeFatalDiagnostic("uncaughtException", new Error("x"), outsideWorkspace(), base)).toBeNull();
      expect(readdirSync(perUser(base))).toEqual([]);
    });
  });

  it("redacts secrets from messages and stacks before writing", () => {
    const key = "sk-ant-" + "a".repeat(40);
    const path = writeFatalDiagnostic("unhandledRejection", new Error(`provider refused ${key}`, { cause: new Error(`retry with ${key}`) }), workspace())!;
    const text = readFileSync(path, "utf8");
    expect(text).not.toContain(key);
    expect(text).toContain("AMC_REDACTED");
  });
});

it("bounds repeated errors, missing stacks and long cause chains in the private fallback", () => {
  const base = mkdtempSync(join(tmpdir(), "amc-fatal-fallback-"));
  dirs.push(base);
  const repeated = new Error("same");
  delete repeated.stack;
  const deep = Array.from({length: 10}).reduce<Error>(cause => new Error("nested", { cause }), repeated);
  const error = new AggregateError([repeated, repeated, deep, ...Array.from({length: 15}, () => "other")], "group");
  const file = writeFatalDiagnostic("uncaughtException", error, base, base);
  expect(file).not.toBeNull();
  const saved = JSON.parse(readFileSync(file!, "utf8")) as {error:{errors: unknown[]; errorsOmitted: number}};
  expect(saved.error.errorsOmitted).toBe(2);
  expect(saved.error.errors[0]).toMatchObject({message:"same", stack:""});
  expect(saved.error.errors[1]).toMatchObject({circular:true});
  expect(JSON.stringify(saved.error.errors[2])).toContain("cause chain deeper");
});

it("reports both fatal events and exits once even when the shutdown hook fails", async () => {
  const cwd = workspace();
  const report = vi.fn();
  const stop = vi.fn().mockRejectedValue(new Error("cannot close"));
  const handlers = new Map<string | symbol, (error: Error) => void>();
  vi.useFakeTimers();
  try {
    vi.spyOn(process, "cwd").mockReturnValue(cwd);
    const exit = vi.spyOn(process, "exit").mockImplementation(() => undefined as never);
    vi.spyOn(process.stdout, "on").mockReturnValue(process.stdout);
    const on = vi.spyOn(process, "on").mockImplementation((name, listener) => {
      handlers.set(name, listener);
      return process;
    });
    installFatalHandlers(report);
    on.mockRestore();
    expect(fatalEventSeen()).toBe(false);
    setFatalShutdownHook(stop, 1000);
    handlers.get("uncaughtException")!(new Error("first"));
    handlers.get("unhandledRejection")!(new Error("second"));
    expect(fatalEventSeen()).toBe(true);
    expect(stop).toHaveBeenCalledOnce();
    expect(exit).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(0);
    expect(exit).toHaveBeenCalledExactlyOnceWith(1);
    expect(report).toHaveBeenCalledWith(expect.stringContaining("Uncaught exception: first"));
    expect(report).toHaveBeenCalledWith(expect.stringContaining("Unhandled rejection: second"));
    expect(report).toHaveBeenCalledWith(expect.stringContaining("cannot close"));
  } finally {
    vi.restoreAllMocks();
    vi.useRealTimers();
  }
});
