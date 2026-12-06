import { Command } from "commander";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * `amc … online schedule …` in process: the verbs reach the schedule module with the right arguments, the start worker's
 * options and supervised result, exit 75 on an exhausted tick budget, the root refusal, and signal-listener cleanup.
 * The schedule itself is tested in onlineProjectionSchedule.test.ts.
 */
const schedule = vi.hoisted(() => ({
  prepareOnlineSchedule: vi.fn(async (..._args: unknown[]) => ({ id: "sched-1", preview: _args[3] })),
  onlineScheduleStatus: vi.fn((..._args: unknown[]) => ({ id: "sched-1", state: "active" })),
  tickOnlineSchedule: vi.fn(async (..._args: unknown[]) => ({ id: "sched-1", ticked: true })),
  startOnlineSchedule: vi.fn(async (..._args: unknown[]) => ({
    schedule: { id: "sched-1", state: "active", watermarkMs: 1000, providerCostUsd: 0.5, secret: "full" },
    ticks: 3,
    stopped: "tick-budget",
  })),
  changeOnlineSchedule: vi.fn(async (..._args: unknown[]) => ({ id: "sched-1", changed: _args[3] })),
}));
vi.mock("../src/eval/onlineProjectionSchedule.js", () => schedule);

const { registerOnlineScheduleCommands } = await import("../src/eval/onlineProjectionScheduleCommands.js");

let out: string[];
const readSpec = vi.fn((path: string) => ({ specFrom: path }));
const run = (...argv: string[]) => {
  const online = new Command().exitOverride();
  registerOnlineScheduleCommands(online, readSpec);
  return online.parseAsync(["schedule", ...argv], { from: "user" });
};
const last = () => JSON.parse(out.at(-1)!);

beforeEach(() => {
  out = [];
  vi.spyOn(console, "log").mockImplementation((...args: unknown[]) => { out.push(args.join(" ")); });
  for (const fn of Object.values(schedule)) fn.mockClear();
  readSpec.mockClear();
});
afterEach(() => {
  vi.restoreAllMocks();
  process.exitCode = undefined;
});

describe("online schedule create and preview", () => {
  it.each([["create", false], ["preview", true]] as const)("%s reads the spec and prepares with preview=%s", async (verb, preview) => {
    await run(verb, "--spec", "spec.json", "--session", "tok");
    expect(readSpec).toHaveBeenCalledWith("spec.json");
    expect(schedule.prepareOnlineSchedule).toHaveBeenCalledWith(process.cwd(), "tok", { specFrom: "spec.json" }, preview);
    expect(last()).toEqual({ id: "sched-1", preview });
  });
});

describe("online schedule id verbs", () => {
  it("status and tick report the schedule", async () => {
    await run("status", "sched-1", "--session", "tok");
    expect(schedule.onlineScheduleStatus).toHaveBeenCalledWith(process.cwd(), "tok", "sched-1");
    expect(last()).toEqual({ id: "sched-1", state: "active" });
    await run("tick", "sched-1", "--session", "tok");
    expect(schedule.tickOnlineSchedule).toHaveBeenCalledWith(process.cwd(), "tok", "sched-1");
    expect(last()).toEqual({ id: "sched-1", ticked: true });
  });

  it.each(["pause", "resume", "cancel"])("%s changes the schedule", async (verb) => {
    await run(verb, "sched-1", "--session", "tok");
    expect(schedule.changeOnlineSchedule).toHaveBeenCalledWith(process.cwd(), "tok", "sched-1", verb);
    expect(last()).toEqual({ id: "sched-1", changed: verb });
  });
});

describe("online schedule start", () => {
  it("runs the worker with the default budget and prints the full result unsupervised", async () => {
    const before = [process.listenerCount("SIGINT"), process.listenerCount("SIGTERM")];
    await run("start", "sched-1", "--session", "tok");
    const [, , , options] = schedule.startOnlineSchedule.mock.calls[0]! as [string, string, string, { maxTicks: number; pollMs: number; signal: AbortSignal }];
    expect(options.maxTicks).toBe(120);
    expect(options.pollMs).toBe(1000);
    expect(options.signal.aborted).toBe(false);
    expect(last().schedule.secret).toBe("full");
    expect(process.exitCode).toBeUndefined();
    expect([process.listenerCount("SIGINT"), process.listenerCount("SIGTERM")]).toEqual(before);
  });

  it("supervised: exits 75 on tick exhaustion and prints the compact result", async () => {
    vi.spyOn(process, "getuid").mockReturnValue(501);
    vi.spyOn(process, "geteuid").mockReturnValue(501);
    await run("start", "sched-1", "--session", "tok", "--supervised", "--max-ticks", "5", "--poll-ms", "200");
    const options = schedule.startOnlineSchedule.mock.calls[0]![3] as { maxTicks: number; pollMs: number };
    expect([options.maxTicks, options.pollMs]).toEqual([5, 200]);
    expect(process.exitCode).toBe(75);
    expect(last()).toEqual({ id: "sched-1", state: "active", ticks: 3, stopped: "tick-budget", watermarkMs: 1000, providerCostUsd: 0.5 });
  });

  it("supervised: a worker that stopped for another reason keeps a zero exit", async () => {
    schedule.startOnlineSchedule.mockResolvedValueOnce({
      schedule: { id: "sched-1", state: "cancelled", watermarkMs: 0, providerCostUsd: 0, secret: "x" }, ticks: 1, stopped: "cancelled",
    });
    await run("start", "sched-1", "--session", "tok", "--supervised");
    expect(process.exitCode).toBeUndefined();
    expect(last().stopped).toBe("cancelled");
  });

  it("a signal aborts the running worker", async () => {
    // Capture the handler instead of emitting a real signal event, which the test runner also listens for.
    const once = vi.spyOn(process, "once");
    let seen: AbortSignal | undefined;
    schedule.startOnlineSchedule.mockImplementationOnce(async (...args: unknown[]) => {
      seen = (args[3] as { signal: AbortSignal }).signal;
      const stop = once.mock.calls.find(([event]) => event === "SIGTERM")![1] as () => void;
      stop();
      return { schedule: { id: "sched-1", state: "active", watermarkMs: 0, providerCostUsd: 0, secret: "x" }, ticks: 0, stopped: "signal" };
    });
    await run("start", "sched-1", "--session", "tok");
    expect(seen?.aborted).toBe(true);
  });

  it.each([["getuid"], ["geteuid"]] as const)("supervised: refuses to run as root (%s 0) and removes its listeners", async (which) => {
    const before = process.listenerCount("SIGINT");
    vi.spyOn(process, "getuid").mockReturnValue(which === "getuid" ? 0 : 501);
    vi.spyOn(process, "geteuid").mockReturnValue(0);
    await expect(run("start", "sched-1", "--session", "tok", "--supervised"))
      .rejects.toThrow("Run the supervised worker as its dedicated unprivileged account.");
    expect(schedule.startOnlineSchedule).not.toHaveBeenCalled();
    expect(process.listenerCount("SIGINT")).toBe(before);
  });
});
